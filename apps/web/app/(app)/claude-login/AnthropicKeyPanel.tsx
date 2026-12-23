'use client';

import { type FormEvent, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SavedMark } from '@/components/ui/saved-mark';
import { WaitStatus } from '@/components/ui/wait-status';
import { useWait } from '@/hooks/use-wait';
import { Skeleton } from '@/components/ui/skeleton';

import { SubscriptionWay } from '../model-provider/SubscriptionWay';
import { StoryAction, useKeySaved } from '../setup/StoryAction';
import { SETUP_KEY } from '../setup/use-setup';
import { ANTHROPIC_KEY_KEY, removeAnthropicKey, saveAnthropicKey, typedKeyProblem, useAnthropicKey } from './anthropic-key-api';
import { CLAUDE_LOGIN_KEY } from './claude-login-api';
import { SubscriptionLogin, useThisComputer } from './SubscriptionLogin';

/** Shown as text. The other messages are for a screen reader: the check mark, or the empty field, shows the rest. */
const UNCHECKED = 'Saved. Anthropic did not answer the check, so Madison tries the key at its first message.';

/**
 * The Anthropic API key of a self-hosted Madison, in the Claude row of the first-run page and of Settings. With no key it has a
 * hidden field: the page checks the form, the server checks the key with Anthropic and stores it encrypted, and Madison's agent
 * uses it for Claude Code only. With a key it shows a check mark, and offers to change or remove it. The key is read
 * from the form when it is sent, and the field is emptied at once: the page never has it after, and never gets it back.
 * A Claude login in `.env` wins over a typed key. Under the field, with `subscription`, the second way: the login with the person's own
 * Claude subscription, which Claude Code does at Anthropic (SubscriptionLogin.tsx). No subscription login and no token is ever typed here.
 * A saved key wins over that login, so the page says so, and offers to remove the key. `signedIn`: Madison runs on the
 * subscription now, so the field opens only on request.
 */
export function AnthropicKeyPanel({
  subscription = false,
  signedIn = false,
  refused = false,
  titled = true,
}: {
  subscription?: boolean;
  signedIn?: boolean;
  /** Anthropic refuses the key: it has no check mark then. */
  refused?: boolean;
  /** Off where the row around it names the key and says its state. */
  titled?: boolean;
}) {
  const queryClient = useQueryClient();
  const { data: key, isPending, refetch } = useAnthropicKey();
  const [typing, setTyping] = useState(false);
  const { waiting: busy, problem, setProblem, run } = useWait();
  const [asksRemove, setAsksRemove] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [asked, setAsked] = useState(false);
  const wantsKey = asked || !signedIn;
  const thisComputer = useThisComputer();
  // On the set-up page the save is the main button of the step.
  const onKeySaved = useKeySaved();

  const refreshLogin = () =>
    Promise.all([queryClient.invalidateQueries({ queryKey: CLAUDE_LOGIN_KEY }), queryClient.invalidateQueries({ queryKey: SETUP_KEY })]);

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const typed = String(new FormData(form).get('key') ?? '').trim();
    // Out of the page at once, also when it is refused.
    form.reset();
    if (!typed) return;
    setProblem(null);
    setDone(null);
    const wrong = typedKeyProblem(typed);
    if (wrong) {
      setProblem(wrong);
      return;
    }
    const saved = await run(async () => {
      const answer = await saveAnthropicKey(typed);
      queryClient.setQueryData(ANTHROPIC_KEY_KEY, answer.key);
      setTyping(false);
      setDone(answer.checked ? 'Saved. Anthropic accepted the key.' : UNCHECKED);
      // The agent takes the key and looks at its login again: the state follows in a moment.
      await refreshLogin();
      onKeySaved?.();
    }, 'The key is not saved. Try again.');
    // With no answer the key can still be saved: the page looks again.
    if (!saved) void queryClient.invalidateQueries({ queryKey: ANTHROPIC_KEY_KEY });
  };

  const remove = async () => {
    setDone(null);
    const removed = await run(async () => {
      queryClient.setQueryData(ANTHROPIC_KEY_KEY, await removeAnthropicKey());
      setAsksRemove(false);
      setDone('Removed.');
      await refreshLogin();
    }, 'The key is not removed. Try again.');
    if (!removed) void queryClient.invalidateQueries({ queryKey: ANTHROPIC_KEY_KEY });
  };

  if (isPending) return <Skeleton className="h-16 w-full" aria-label="Loading the Anthropic API key" />;
  // A later read that fails changes nothing: what is open here, such as a login, goes on.
  if (!key)
    return (
      <Callout
        tone="danger"
        action={
          <Button size="sm" variant="outline" onClick={() => void refetch()}>
            Try again
          </Button>
        }
      >
        Madison could not read its Anthropic API key.
      </Callout>
    );
  // The agent's own login wins. A key saved here before is not used: it can be removed, so that it does not come back later.
  if (key.inSettings) {
    if (key.source === 'none') return null;
    return (
      <div className="space-y-2" role="group" aria-label="Anthropic API key">
        {problem ? <Callout tone="danger">{problem}</Callout> : null}
        <p className="text-sm text-muted-foreground">
          A key saved in Madison is not used: the Claude login of the agent&apos;s settings wins.
        </p>
        <Button type="button" size="sm" variant="ghost-danger" loading={busy} onClick={() => void remove()}>
          {busy ? 'Removing…' : 'Remove saved key'}
        </Button>
      </div>
    );
  }

  const stored = key.source === 'stored';
  const form = typing || !stored;
  if (!stored && !wantsKey)
    return (
      <>
        {done ? (
          <p role="status" className="sr-only">
            {done}
          </p>
        ) : null}
        <Button type="button" size="sm" variant="outline" className="w-fit" onClick={() => setAsked(true)}>
          Use an Anthropic API key
        </Button>
      </>
    );
  return (
    <div className="space-y-3">
      <div className="space-y-3" role="group" aria-label="Anthropic API key">
        {key.source === 'unreadable' ? (
          <p className="text-sm text-muted-foreground">Madison cannot open the saved key. Paste it again.</p>
        ) : null}
        {done && !problem ? (
          <p role="status" className={done === UNCHECKED ? 'text-sm text-muted-foreground' : 'sr-only'}>
            {done}
          </p>
        ) : null}
        {problem ? <Callout tone="danger">{problem}</Callout> : null}
        {busy ? <WaitStatus /> : null}
        {form ? (
          // A person who types here keeps the field, and what the save says, when the other login starts to work meanwhile.
          <form id="anthropic-key-form" onSubmit={save} onInput={() => setAsked(true)} className="space-y-2">
            <Label htmlFor="anthropic-key" className={titled ? undefined : 'sr-only'}>
              Anthropic API key
            </Label>
            <div className="flex flex-wrap gap-2">
              <Input
                id="anthropic-key"
                name="key"
                type="password"
                autoComplete="off"
                spellCheck={false}
                placeholder="sk-ant-…"
                required
                disabled={busy || !key.canStore}
                className="min-w-0 flex-1 basis-40"
              />
              {onKeySaved ? (
                <StoryAction>
                  <Button type="submit" form="anthropic-key-form" size="lg" loading={busy} disabled={!key.canStore}>
                    {busy ? 'Checking…' : 'Save and continue'}
                  </Button>
                </StoryAction>
              ) : (
                <Button type="submit" loading={busy} disabled={!key.canStore}>
                  {busy ? 'Checking…' : 'Save'}
                </Button>
              )}
              {typing && stored ? (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    setProblem(null);
                    setTyping(false);
                  }}
                >
                  Cancel
                </Button>
              ) : null}
            </div>
            {key.canStore ? null : <p className="text-sm text-danger">Madison can store no key: MADISON_SECRET_KEY is not set.</p>}
          </form>
        ) : (
          <div className="space-y-2">
            {titled ? (
              <p className="flex items-center gap-1 text-sm font-medium text-foreground">
                Anthropic API key
                {refused ? null : <SavedMark />}
              </p>
            ) : null}
            {asksRemove ? (
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm text-foreground">Remove the key?</p>
                <Button type="button" size="sm" variant="destructive" loading={busy} onClick={() => void remove()}>
                  {busy ? 'Removing…' : 'Remove'}
                </Button>
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setAsksRemove(false)}>
                  Cancel
                </Button>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setDone(null);
                    setProblem(null);
                    setTyping(true);
                  }}
                >
                  Change
                </Button>
                <Button type="button" size="sm" variant="ghost-danger" onClick={() => setAsksRemove(true)}>
                  Remove
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
      {/* The login is Claude Code's own, on Anthropic's page: this page has no claude.ai sign-in. */}
      {!subscription || signedIn || !thisComputer ? null : stored ? (
        <SubscriptionWay label="Use your Claude subscription">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm text-foreground">Your API key is used. Remove it to use your subscription.</p>
            <Button type="button" size="sm" variant="destructive" loading={busy} onClick={() => void remove()}>
              {busy ? 'Removing…' : 'Remove key'}
            </Button>
          </div>
        </SubscriptionWay>
      ) : (
        <SubscriptionLogin />
      )}
    </div>
  );
}

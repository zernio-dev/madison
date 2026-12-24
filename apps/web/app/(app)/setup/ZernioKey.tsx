'use client';

import { type FormEvent, type Ref, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';

import type { ZernioKeyStatus } from '@madison/core/madison';

import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { ExternalLink, KeyRound } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toast } from '@/components/ui/sonner';
import { WaitStatus } from '@/components/ui/wait-status';
import type { LoginPage } from '@/libs/auth/local-zernio-login';
import { signInErrorMessage } from '@/libs/auth/sign-in-errors';
import { startZernioLogin, useBackFromZernio } from '@/libs/auth/start-zernio-login';

import { saveZernioKey } from './connect-api';
import { StoryAction } from './StoryAction';
import { SETUP_KEY } from './use-setup';

type Step = 'idle' | 'typing' | 'saving' | 'leaving';

/** The button of the Zernio login, for what the install uses now. */
const LOGIN_WORDS: Partial<Record<ZernioKeyStatus['source'], string>> = {
  reconnect: 'Reconnect Zernio',
  stored: 'Use your Zernio login',
  // It works, but the person can want to give Madison more at Zernio, such as the right to write.
  login: 'Connect again',
  none: 'Log in with Zernio',
  unreadable: 'Log in with Zernio',
};

/**
 * The change of what this Madison uses for Zernio. `words`: the button of the Zernio login, missing when the login cannot take the
 * place of the key. `fixed`: a key of the settings wins, or neither a key nor a login would be taken, so there is nothing to do in the page.
 */
export function useZernioKeyChange(status: ZernioKeyStatus, from: LoginPage) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const [step, setStep] = useState<Step>('idle');
  const [problem, setProblem] = useState<string | null>(null);
  useBackFromZernio(() => setStep((now) => (now === 'leaving' ? 'idle' : now)));

  async function change(send: () => Promise<unknown>, { during, after }: { during: Step; after: Step }) {
    setStep(during);
    setProblem(null);
    try {
      await send();
      await queryClient.invalidateQueries({ queryKey: SETUP_KEY });
      // The name of the owner may be another now (a new key is another person's); the sidebar is rendered by the server.
      router.refresh();
      setStep('idle');
      toast.success('Zernio key saved.');
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'The key is not changed. Try again.');
      setStep(after);
      // With no answer the key can still be saved: the page looks again.
      void queryClient.invalidateQueries({ queryKey: SETUP_KEY });
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // Read from the form and not kept in the state: after a save the key is nowhere in the page.
    const key = String(new FormData(event.currentTarget).get('key') ?? '').trim();
    if (key) void change(() => saveZernioKey(key), { during: 'saving', after: 'typing' });
  }

  async function connect() {
    setStep('leaving');
    setProblem(null);
    const failure = await startZernioLogin(from);
    if (!failure) return;
    setProblem(signInErrorMessage(failure));
    setStep('idle');
  }

  return {
    problem,
    save,
    connect,
    words: status.noLogin ? undefined : LOGIN_WORDS[status.source],
    fixed: status.source === 'env' || !status.canStore || status.needsOldSecret === true,
    // The form stays while the key is saved, so a refused key is still in it.
    typing: step === 'typing' || step === 'saving',
    busy: step === 'saving',
    leaving: step === 'leaving',
    startTyping: () => setStep('typing'),
    cancel: () => setStep('idle'),
  };
}

/** The field of the key, the same in the set-up and in Settings. `alone`: its buttons are the main ones of the step. No `cancel`: the key is the only way. */
export function ZernioKeyForm({
  save,
  cancel,
  busy,
  inputRef,
  alone = false,
}: Pick<ReturnType<typeof useZernioKeyChange>, 'save' | 'busy'> & {
  cancel?: () => void;
  inputRef?: Ref<HTMLInputElement>;
  alone?: boolean;
}) {
  const size = alone ? 'lg' : 'md';
  const buttons = (
    <>
      <Button type="submit" form="zernio-key-form" size={size} loading={busy}>
        {busy || alone ? null : <KeyRound />}
        {busy ? 'Checking…' : 'Add API key'}
      </Button>
      {cancel ? (
        <Button type="button" size={size} variant="ghost" disabled={busy} onClick={cancel}>
          Cancel
        </Button>
      ) : null}
    </>
  );
  return (
    <form id="zernio-key-form" onSubmit={save} className="space-y-2">
      <Label htmlFor="zernio-key">Zernio API key</Label>
      <div className="flex flex-wrap gap-2">
        <Input
          ref={inputRef}
          id="zernio-key"
          name="key"
          type="password"
          autoComplete="off"
          spellCheck={false}
          required
          disabled={busy}
          className="min-w-0 flex-1 basis-40"
        />
        {alone ? (
          <StoryAction>
            <div className="flex flex-col gap-2 lg:flex-row-reverse">{buttons}</div>
          </StoryAction>
        ) : (
          buttons
        )}
      </div>
      {busy ? <WaitStatus /> : null}
      <a
        href="https://zernio.com/dashboard/api-keys"
        target="_blank"
        rel="noreferrer"
        className="inline-block text-sm text-muted-foreground underline underline-offset-2 hover:text-foreground"
      >
        Make a key in Zernio
        <ExternalLink className="ml-1 inline size-3.5" />
      </a>
    </form>
  );
}

/**
 * What this Madison uses for Zernio, and the change of it, in the set-up (Settings has OwnZernioRow): the owner's Zernio login, or an API
 * key that is stored in Madison. The new one replaces the other. Neither can only be removed: it is how the owner signs in. A key of the
 * settings wins, so then there is nothing to do here. `alone`: Zernio is the one thing to do on its step, so its buttons are the main ones, in the place of Continue.
 */
export function ZernioKey({ status, from, alone = false }: { status: ZernioKeyStatus; from: LoginPage; alone?: boolean }) {
  const { problem, save, connect, words, fixed, typing, busy, leaving, startTyping, cancel } = useZernioKeyChange(status, from);
  if (fixed) return null;
  // Where there is no login to choose, the key is the only way: its field is there at once.
  const onlyKey = alone && !words;
  return (
    <div className="space-y-2">
      {problem ? <Callout tone="danger">{problem}</Callout> : null}
      {typing || onlyKey ? (
        <ZernioKeyForm save={save} cancel={onlyKey ? undefined : cancel} busy={busy} alone={alone} />
      ) : (
        <div className={alone ? 'flex flex-col gap-2' : 'flex flex-wrap gap-2'}>
          {/* No Continue under them: they are the way on. */}
          {alone ? <StoryAction>{null}</StoryAction> : null}
          {words ? (
            <Button
              type="button"
              size={alone ? 'lg' : 'sm'}
              variant={status.source === 'stored' || status.source === 'login' ? 'outline' : 'default'}
              loading={leaving}
              onClick={() => void connect()}
            >
              {words}
            </Button>
          ) : null}
          <Button type="button" size={alone ? 'lg' : 'sm'} variant="outline" disabled={leaving} onClick={startTyping}>
            {alone ? null : <KeyRound />}
            {status.source === 'stored' ? 'Change' : 'Use an API key'}
          </Button>
        </div>
      )}
    </div>
  );
}

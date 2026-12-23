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
import { SETUP_KEY } from './use-setup';

type Step = 'idle' | 'typing' | 'saving' | 'leaving';

/** The button of the Zernio login, for what the install uses now. */
const LOGIN_WORDS: Partial<Record<ZernioKeyStatus['source'], string>> = {
  reconnect: 'Reconnect Zernio',
  stored: 'Use your Zernio login',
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

/** The field of the key, the same in the set-up and in Settings. */
export function ZernioKeyForm({
  save,
  cancel,
  busy,
  inputRef,
}: Pick<ReturnType<typeof useZernioKeyChange>, 'save' | 'cancel' | 'busy'> & { inputRef?: Ref<HTMLInputElement> }) {
  return (
    <form onSubmit={save} className="space-y-2">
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
          className="min-w-0 flex-1"
        />
        <Button type="submit" size="sm" loading={busy}>
          {busy ? null : <KeyRound />}
          {busy ? 'Checking…' : 'Add API key'}
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={cancel}>
          Cancel
        </Button>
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
 * settings wins, so then there is nothing to do here.
 */
export function ZernioKey({ status, from }: { status: ZernioKeyStatus; from: LoginPage }) {
  const { problem, save, connect, words, fixed, typing, busy, leaving, startTyping, cancel } = useZernioKeyChange(status, from);
  if (fixed) return null;
  return (
    <div className="space-y-2">
      {problem ? <Callout tone="danger">{problem}</Callout> : null}
      {typing ? (
        <ZernioKeyForm save={save} cancel={cancel} busy={busy} />
      ) : (
        <div className="flex flex-wrap gap-2">
          {words ? (
            <Button
              type="button"
              size="sm"
              variant={status.source === 'stored' ? 'outline' : 'default'}
              loading={leaving}
              onClick={() => void connect()}
            >
              {words}
            </Button>
          ) : null}
          <Button type="button" size="sm" variant="outline" disabled={leaving} onClick={startTyping}>
            <KeyRound />
            {status.source === 'stored' ? 'Change' : 'Use an API key'}
          </Button>
        </div>
      )}
    </div>
  );
}

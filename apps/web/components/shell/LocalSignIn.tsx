'use client';

import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { usePageRuns } from '@/hooks/use-page-runs';
import { SIGNED_OUT, signInErrorMessage } from '@/libs/auth/sign-in-errors';
import { startZernioLogin, useBackFromZernio } from '@/libs/auth/start-zernio-login';

import { LocalSignInForm } from './LocalSignInForm';
import { ZernioButton } from './ZernioButton';

const KEYS_PAGE = 'https://zernio.com/dashboard/api-keys';

/**
 * The first screen of a self-hosted Madison: "Log in with Zernio", and below it the small way with an API key. `login` is false
 * when the settings (.env) have a key, which wins over a login: then the key is the one way in. `reason` is a code that sent the
 * person back here (`/?error=<code>`), `next` the page where the login goes on (`returnAddress`).
 */
export function LocalSignIn({ login, reason = null, next = null }: { login: boolean; reason?: string | null; next?: string | null }) {
  const [withKey, setWithKey] = useState(!login);
  const [pending, setPending] = useState(false);
  const runs = usePageRuns();
  const [code, setCode] = useState<string | null>(reason);
  useBackFromZernio(() => setPending(false));

  if (withKey)
    return (
      <div className="space-y-4">
        <LocalSignInForm reason={login ? null : reason} next={next} />
        <p className="text-sm text-muted-foreground">
          Make a key at{' '}
          <a href={KEYS_PAGE} className="underline hover:text-foreground">
            zernio.com/dashboard/api-keys
          </a>
        </p>
        {login ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => (setCode(null), setWithKey(false))}>
            Back
          </Button>
        ) : null}
      </div>
    );

  const start = async () => {
    setPending(true);
    setCode(null);
    const failure = await startZernioLogin('sign-in', next);
    if (!failure) return;
    setCode(failure);
    setPending(false);
  };
  const message = signInErrorMessage(code);
  return (
    <div className="flex flex-col gap-3">
      <ZernioButton words="Log in with" pending={pending} onClick={() => void start()} />
      {message ? (
        <p
          role={code === SIGNED_OUT ? 'status' : 'alert'}
          className={code === SIGNED_OUT ? 'text-sm text-muted-foreground' : 'text-sm text-foreground'}
        >
          {message}
        </p>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="self-center"
        disabled={pending || !runs}
        aria-busy={!runs || undefined}
        onClick={() => setWithKey(true)}
      >
        Use an API key
      </Button>
    </div>
  );
}

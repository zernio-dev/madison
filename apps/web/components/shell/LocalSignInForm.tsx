'use client';

import { type FormEvent, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Eye, EyeOff } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { usePageRuns } from '@/hooks/use-page-runs';
import { authClient } from '@/libs/auth/client';
import { LOCAL_SIGN_IN_FAILED, SIGNED_OUT, signInErrorMessage, TOO_MANY_TRIES } from '@/libs/auth/sign-in-errors';

/**
 * Local sign-in (`MADISON_AUTH=local`): the form in the sign-in card of a self-hosted Madison (the page draws the logo, the title
 * and the link to make a key). The one field (the Zernio API key), one button, and the reason when it fails. The key goes in the body of one request and nowhere else: not
 * in the address, and not in this page's state, which is why the form reads it when it is sent. A refused key stays in the
 * field, so a typo is easy to fix. `reason` is a code that sent the person back here (`/?error=<code>`), `next` where the login goes on.
 */
export function LocalSignInForm({ reason = null, next = null }: { reason?: string | null; next?: string | null }) {
  const [pending, setPending] = useState(false);
  const runs = usePageRuns();
  const [shown, setShown] = useState(false);
  const [code, setCode] = useState<string | null>(reason);
  const field = useRef<HTMLInputElement>(null);
  const message = signInErrorMessage(code);
  const signIn = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const key = String(new FormData(event.currentTarget).get('key') ?? '').trim();
    if (!key) return;
    setPending(true);
    setCode(null);
    let failure: string | null = null;
    try {
      // With a JSON body: behind Next, better-auth answers 415 to a POST without a content type.
      const { error } = await authClient.$fetch<{ signedIn: boolean }>('/sign-in/local', { method: 'POST', body: { key } });
      // The 429 of the wrong-key limit has a code too; a proxy in between may answer 429 without one.
      if (error) failure = error.status === 429 ? TOO_MANY_TRIES : ((error as { code?: string }).code ?? LOCAL_SIGN_IN_FAILED);
    } catch {
      // No answer: Madison has stopped.
      failure = LOCAL_SIGN_IN_FAILED;
    }
    if (!failure) {
      // The button stays busy until the page has gone.
      window.location.assign(next ?? '/');
      return;
    }
    setCode(failure);
    setPending(false);
    // Disabled fields lose focus, so it comes back after the field is enabled again.
    setTimeout(() => field.current?.focus(), 0);
  };
  return (
    // A press before the page runs sends the form itself: as a POST the key is in no address.
    <form method="post" onSubmit={signIn} className="w-full space-y-3 text-left">
      <Label htmlFor="zernio-key">Zernio API key</Label>
      <div className="relative">
        <Input
          ref={field}
          id="zernio-key"
          name="key"
          type={shown ? 'text' : 'password'}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          // The one thing on the page to do.
          autoFocus
          required
          disabled={pending}
          aria-invalid={message && code !== SIGNED_OUT ? true : undefined}
          aria-describedby={message ? 'sign-in-problem' : undefined}
          className="pr-10"
        />
        <button
          type="button"
          onClick={() => setShown((value) => !value)}
          aria-label={shown ? 'Hide key' : 'Show key'}
          aria-pressed={shown}
          className="absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          {shown ? <EyeOff aria-hidden className="size-4" /> : <Eye aria-hidden className="size-4" />}
        </button>
      </div>
      {message ? (
        <p
          id="sign-in-problem"
          role={code === SIGNED_OUT ? 'status' : 'alert'}
          className={code === SIGNED_OUT ? 'text-sm text-muted-foreground' : 'text-sm text-foreground'}
        >
          {message}
        </p>
      ) : null}
      <Button type="submit" className="h-11 w-full text-base" disabled={pending || !runs} aria-busy={pending || !runs}>
        {pending ? 'Checking…' : 'Open Madison'}
      </Button>
    </form>
  );
}

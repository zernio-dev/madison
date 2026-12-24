'use client';

import { type ComponentProps, type ReactNode, useEffect, useRef, useState } from 'react';

import { firstSetupAddress, joinAddress, loginAddress } from '@/libs/addresses';
import { authClient } from '@/libs/auth/client';
import { WaitProblem } from '@/components/ui/wait-status';
import { ErrorMark } from '@/components/ui/marks';
import { useBackFromZernio } from '@/libs/auth/start-zernio-login';
import {
  cloudSignInErrorMessage,
  JOIN_AGAIN,
  JOIN_ENDED,
  SIGN_IN_NOT_STARTED,
  TOO_MANY_TRIES,
  TURNSTILE_BLOCKED,
  TURNSTILE_FAILED,
} from '@/libs/auth/sign-in-errors';

import { ZernioLogo } from './ZernioLogo';

/** Who signs people in to this Madison (`MADISON_SIGN_IN`), in the order of the buttons. */
export type SignInWith = 'google' | 'zernio';
const NAMES: Record<SignInWith, string> = { google: 'Google', zernio: 'Zernio' };

/** Cloudflare's script, rendered by hand: the token is read once, when the person presses the button. */
const TURNSTILE_SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
/** After this time with no answer the page says so. A check that asks the person to click has no such end. */
const TURNSTILE_WAIT_MS = 15_000;

type Turnstile = {
  render: (element: HTMLElement, options: Record<string, unknown>) => string;
  reset: (widgetId: string) => void;
  remove: (widgetId: string) => void;
};
declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

let scriptLoad: Promise<Turnstile> | undefined;

function loadTurnstile(): Promise<Turnstile> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  scriptLoad ??= new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = TURNSTILE_SCRIPT;
    script.async = true;
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error('no turnstile')));
    script.onerror = () => {
      scriptLoad = undefined;
      reject(new Error('turnstile did not load'));
    };
    document.head.appendChild(script);
  });
  return scriptLoad;
}

/** Google's "G" mark, as its sign-in branding asks for on the button. */
function GoogleMark() {
  return (
    <svg aria-hidden viewBox="0 0 48 48" className="size-[18px]">
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  );
}

type ButtonProps = Pick<ComponentProps<'button'>, 'onClick' | 'disabled' | 'aria-busy' | 'aria-describedby'>;

/** Google's rules for the button with its mark allow "Sign in", "Sign up" and "Continue" with Google. */
const LOOKS: Record<SignInWith, (props: ButtonProps) => ReactNode> = {
  google: (props) => (
    <button
      type="button"
      {...props}
      className="inline-flex h-11 w-full items-center justify-center gap-3 rounded-md border border-[#747775] bg-white px-4 font-sans text-[15px] font-medium text-[#1F1F1F] transition-colors hover:bg-[#F8F9FA] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-60 aria-busy:cursor-wait dark:border-[#8E918F] dark:bg-[#131314] dark:text-[#E3E3E3] dark:hover:bg-[#1F1F20]"
    >
      <GoogleMark />
      Continue with Google
    </button>
  ),
  // As ZernioButton.
  zernio: (props) => (
    <button
      type="button"
      {...props}
      aria-label="Log in with Zernio"
      className="inline-flex h-11 w-full items-center justify-center rounded-md border border-transparent bg-foreground px-5 font-sans text-[16px] font-medium leading-6 text-background transition-colors duration-150 hover:bg-foreground/85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground disabled:cursor-not-allowed disabled:opacity-60 aria-busy:cursor-wait"
    >
      <span className="inline-flex items-baseline gap-[0.3em]">
        Log in with <ZernioLogo className="h-[13.8px] w-auto" />
      </span>
    </button>
  ),
};

/** The codes of better-auth's captcha plugin, all of which mean that Turnstile did not pass. */
const CAPTCHA_CODES = new Set(['VERIFICATION_FAILED', 'MISSING_RESPONSE', 'UNKNOWN_ERROR']);

/**
 * The sign-in of a hosted Madison (`MADISON_MODE=cloud`): Cloudflare's Turnstile check, then a button for each of `providers`. The
 * buttons wait for the check, and send its token with the start of the sign-in (`x-captcha-response`), which the server checks with
 * Cloudflare before it sends the person to Google or Zernio (`libs/auth/cloud-auth.ts`). A token works once, so a failed try asks for a
 * new check. A refusal after that is the login page's to show (`/?error=<code>`).
 * `autoStart` (the landing's link, `/?start=google` or `/?start=zernio`): the first token starts the sign-in with that provider by itself,
 * the same call as its button. A check that Turnstile shows is answered first. Only one try starts by itself: after a failure
 * the button is the way.
 * `join`: the person came back from Zernio with the address of a user who is there already, and this one sign-in with Google joins them.
 * `next`: the page of the app where the person goes on after the login (`returnAddress`).
 * `googleBefore`: a small line for the people who signed up with Google, where people sign in with Zernio alone.
 */
export function CloudSignIn({
  providers,
  siteKey,
  invite = null,
  next = null,
  autoStart = null,
  join = false,
  googleBefore = false,
}: {
  providers: readonly [SignInWith, ...SignInWith[]];
  siteKey: string;
  invite?: string | null;
  next?: string | null;
  autoStart?: SignInWith | null;
  join?: boolean;
  googleBefore?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const widget = useRef<{ api: Turnstile; id: string } | null>(null);
  const [token, setToken] = useState<string | null>(null);
  /** The provider that the person goes to now. */
  const [pending, setPending] = useState<SignInWith | null>(null);
  const [code, setCode] = useState<string | null>(null);
  // Whether the one try of `autoStart` is still to come.
  const autoTry = useRef(autoStart);
  // Back from Google or Zernio, and the browser kept the page as it was left: its check is used. Load it again.
  // With `join` the page still offers Google alone: the Zernio login of before waits for it.
  const here = loginAddress({ error: join ? JOIN_AGAIN : null, invite, next });
  useBackFromZernio(() => pending && window.location.replace(here));
  /** Each "Try again" after a check that failed loads the check again. */
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let gone = false;
    const late = setTimeout(() => setCode(TURNSTILE_BLOCKED), TURNSTILE_WAIT_MS);
    loadTurnstile().then(
      (api) => {
        if (gone || !box.current) return;
        const id = api.render(box.current, {
          sitekey: siteKey,
          action: 'sign-in',
          // The look of the system, as a signed-out page has (ThemeProvider follows it until the person picks one).
          theme: 'auto',
          size: 'flexible',
          'before-interactive-callback': () => clearTimeout(late),
          callback: (value: string) => {
            clearTimeout(late);
            setCode((shown) => (shown === TURNSTILE_BLOCKED ? null : shown));
            setToken(value);
            if (autoTry.current) void signInRef.current(autoTry.current, value);
          },
          'expired-callback': () => setToken(null),
          'error-callback': () => {
            clearTimeout(late);
            setToken(null);
            setCode(TURNSTILE_FAILED);
          },
        });
        widget.current = { api, id };
      },
      () => {
        clearTimeout(late);
        if (!gone) setCode(TURNSTILE_BLOCKED);
      },
    );
    return () => {
      gone = true;
      clearTimeout(late);
      if (widget.current) widget.current.api.remove(widget.current.id);
      widget.current = null;
    };
  }, [siteKey, attempt]);

  const signIn = async (provider: SignInWith, captcha: string | null = token) => {
    if (!captcha) return;
    autoTry.current = null;
    setPending(provider);
    setCode(null);
    // The address that Back leads to: nothing starts by itself there (`start`), and it is no page of a refusal (`error`), but for `join`. A person who is
    // logged in by then goes on to the app from it (login/page.tsx).
    window.history.replaceState(window.history.state, '', here);
    // On success the browser leaves for Google or Zernio; a refusal after that comes back as /?error=<code>.
    const { error } = await authClient.signIn
      .social({
        provider,
        // /join opens the app at once, unless an invite waits for the person, or they came with the link of one.
        callbackURL: joinAddress({ invite, next }),
        // A person with an invite reads whose it is; a new workspace opens its set-up, and then the page that the person asked for.
        newUserCallbackURL: invite ? joinAddress({ invite, next }) : firstSetupAddress(next),
        // A refusal keeps the invite in the address, so a second try (with the right account) still joins.
        errorCallbackURL: loginAddress({ invite, next }),
        ...(invite || join ? { additionalData: { ...(invite ? { invite } : {}), ...(join ? { join } : {}) } } : {}),
        fetchOptions: { headers: { 'x-captcha-response': captcha } },
      })
      // No answer: the network, or Madison is away.
      .catch(() => ({ error: { code: undefined, status: 0 } }));
    if (!error) return;
    if (error.code === JOIN_ENDED) return window.location.assign(loginAddress({ error: JOIN_ENDED, invite, next }));
    setCode(error.code && CAPTCHA_CODES.has(error.code) ? TURNSTILE_FAILED : error.status === 429 ? TOO_MANY_TRIES : SIGN_IN_NOT_STARTED);
    setPending(null);
    setToken(null);
    if (widget.current) widget.current.api.reset(widget.current.id);
  };

  const signInRef = useRef(signIn);
  signInRef.current = signIn;

  const checkAgain = () => {
    // A script that is still on its way after the wait is asked for again.
    if (!window.turnstile) scriptLoad = undefined;
    setCode(null);
    setToken(null);
    setAttempt((last) => last + 1);
  };

  const message = cloudSignInErrorMessage(code, { zernio: providers.includes('zernio') });
  return (
    <div className="w-full space-y-3">
      <div ref={box} data-turnstile className="min-h-[65px] w-full" />
      {autoStart && pending ? (
        <p role="status" className="text-left text-sm text-muted-foreground">
          Taking you to {NAMES[pending]}…
        </p>
      ) : null}
      {!message ? null : code === SIGN_IN_NOT_STARTED || code === TOO_MANY_TRIES ? (
        <p id="sign-in-problem" role="alert" className="text-left text-sm font-medium text-foreground">
          <ErrorMark />
          {message}
        </p>
      ) : (
        <div id="sign-in-problem" className="text-left">
          <WaitProblem onRetry={checkAgain}>{message}</WaitProblem>
        </div>
      )}
      {providers.map((provider) => {
        const Look = LOOKS[provider];
        return (
          <Look
            key={provider}
            onClick={() => void signIn(provider)}
            disabled={!token || pending !== null}
            aria-busy={pending === provider}
            aria-describedby={message ? 'sign-in-problem' : undefined}
          />
        );
      })}
      {googleBefore ? (
        <p className="pt-1 text-sm text-muted-foreground">
          Signed up with Google before?{' '}
          <button
            type="button"
            onClick={() => void signIn('google')}
            disabled={!token || pending !== null}
            className="h-auto! text-sm! underline underline-offset-2 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60"
          >
            Log in with Google
          </button>
        </p>
      ) : null}
    </div>
  );
}

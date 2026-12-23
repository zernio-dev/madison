'use client';

import { useEffect, useRef } from 'react';

import { timedFetch } from '@/libs/timed-fetch';

import type { LoginPage } from './local-zernio-login';
import { LOCAL_SIGN_IN_FAILED } from './sign-in-errors';

/**
 * "Log in with Zernio" of a self-hosted Madison: sends the browser to Zernio's page, which sends it back to `from`, or after a sign-in to `next`. Gives the code
 * of what went wrong, or null when the browser is on its way: the button then stays busy.
 */
export async function startZernioLogin(from: LoginPage, next: string | null = null): Promise<string | null> {
  try {
    const response = await timedFetch('/api/auth/zernio/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(next ? { from, next } : { from }),
    });
    const answer = (await response.json()) as { url?: string; code?: string };
    if (!response.ok || !answer.url) return answer.code ?? LOCAL_SIGN_IN_FAILED;
    window.location.assign(answer.url);
    return null;
  } catch {
    // No answer: Madison has stopped.
    return LOCAL_SIGN_IN_FAILED;
  }
}

/** Runs `back` when the browser shows the page again from its cache: the person pressed Back at Zernio, and the button must work again. */
export function useBackFromZernio(back: () => unknown): void {
  const latest = useRef(back);
  useEffect(() => {
    latest.current = back;
  });
  useEffect(() => {
    const shown = (event: PageTransitionEvent) => {
      if (event.persisted) latest.current();
    };
    window.addEventListener('pageshow', shown);
    return () => window.removeEventListener('pageshow', shown);
  }, []);
}

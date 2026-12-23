'use client';

import { useState } from 'react';

import { loginAddress } from '@/libs/addresses';
import { authClient } from '@/libs/auth/client';

import { ZernioButton } from './ZernioButton';

/** "Log in with Zernio" of a Madison with an OAuth client in its settings. `next`: where the person goes on (`returnAddress`), else the first page. */
export function SignInButton({ next = null }: { next?: string | null }) {
  const [pending, setPending] = useState(false);
  const signIn = async () => {
    setPending(true);
    // On success the browser leaves for Zernio; on failure Zernio or better-auth sends it back to /?error=<code>.
    const { error } = await authClient.signIn.social({
      provider: 'zernio',
      callbackURL: next ?? '/',
      errorCallbackURL: loginAddress({ next }),
    });
    if (error) {
      window.location.assign(loginAddress({ error: error.code ?? 'sign_in_failed', next }));
    }
  };
  return <ZernioButton words="Log in with" pending={pending} onClick={() => void signIn()} />;
}

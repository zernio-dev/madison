'use client';

import { useEffect, useState } from 'react';

import { Callout } from '@/components/ui/callout';
import { toast } from '@/components/ui/sonner';
import { signInErrorMessage } from '@/libs/auth/sign-in-errors';

/** The way back from Zernio's page (`?zernio=connected`, or the code of what went wrong). The address loses it: a reload says nothing. */
export function ZernioReturn() {
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    const url = new URL(window.location.href);
    const result = url.searchParams.get('zernio');
    if (!result) return;
    url.searchParams.delete('zernio');
    window.history.replaceState(window.history.state, '', url);
    if (result === 'connected') toast.success('Zernio connected.');
    else setProblem(signInErrorMessage(result));
  }, []);
  return problem ? <Callout tone="danger">{problem}</Callout> : null;
}

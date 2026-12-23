'use client';

import { useMemo } from 'react';
import { useSearchParams } from 'next/navigation';

import { dropAskParam, forgetAsk, readAsk } from '../ask-madison';
import { MadisonChat } from './MadisonChat';

/** The chat, handed what "Ask Madison" stored under `?ask=`: a draft it opens once, then the token leaves the address. */
export function ChatView({ userId, cloud = false, ofSetup = false }: { userId: string; cloud?: boolean; ofSetup?: boolean }) {
  const token = useSearchParams().get('ask');
  const ask = useMemo(() => (token ? readAsk(token) : null), [token]);
  const started = () => {
    if (token) forgetAsk(token);
    dropAskParam();
  };
  return (
    <MadisonChat userId={userId} ask={token && ask ? { ...ask, token } : null} onAskStarted={started} cloud={cloud} ofSetup={ofSetup} />
  );
}

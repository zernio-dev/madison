'use client';

import { type MouseEvent, useState } from 'react';

import { openChat } from '@/lib/crisp';
import { SUPPORT_URL } from '@/lib/links';

/** Opens the support chat. If the chat does not open (an ad blocker), the link says so and leads to Zernio's support page. */
export function ChatLink() {
  const [state, setState] = useState<'ready' | 'opening' | 'blocked'>('ready');

  async function open(event: MouseEvent) {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    if (state === 'opening') return;
    setState('opening');
    // A chat that opens after the wait takes the note away again.
    setState((await openChat(() => setState('ready'))) ? 'ready' : 'blocked');
  }

  return (
    <span aria-live="polite">
      {state === 'blocked' ? (
        <>
          The chat did not open. <a href={SUPPORT_URL}>Get help here</a>
        </>
      ) : (
        <a href={SUPPORT_URL} onClick={open}>
          {state === 'opening' ? 'Opening the chat…' : 'Chat with us'}
        </a>
      )}
    </span>
  );
}

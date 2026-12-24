'use client';

import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useSupportChat } from '@/components/shell/SupportChat';
import { ZERNIO_SUPPORT } from '@/libs/site-links';

/**
 * Over the set-up of a workspace that the sign-in just made (`?welcome=new`), or that was just
 * connected (`?zernio=stored`), when another workspace here is connected to the same
 * workspace at Zernio, which this person's own login proved. Whose it is stays unsaid: support, who can see it, asks its owner for the
 * invite. "Continue with my own workspace" takes the mark out of the address, so the block does not come back with a reload.
 */
export function TeamIsHere() {
  const openChat = useSupportChat();
  const [closed, setClosed] = useState(false);
  if (closed) return null;
  const goOn = () => {
    const to = new URL(window.location.href);
    to.searchParams.delete('welcome');
    to.searchParams.delete('zernio');
    // With no state of ours, as SetupStory does it: with Next's own state a refresh would write the old address back.
    window.history.replaceState(null, '', to);
    setClosed(true);
  };
  return (
    <div className="mx-auto w-full max-w-lg pt-4 pb-6">
      <Card padding="md" role="group" aria-label="Your team already uses Madison">
        <h2 className="type-section-title">Your team already uses Madison</h2>
        <div className="mt-3 flex flex-wrap gap-2">
          {openChat ? (
            <Button type="button" size="sm" onClick={() => openChat()}>
              Ask for an invite
            </Button>
          ) : (
            <Button asChild size="sm">
              <a href={ZERNIO_SUPPORT} target="_blank" rel="noopener noreferrer">
                Ask for an invite
              </a>
            </Button>
          )}
          <Button type="button" size="sm" variant="outline" onClick={goOn}>
            Continue with my own workspace
          </Button>
        </div>
      </Card>
    </div>
  );
}

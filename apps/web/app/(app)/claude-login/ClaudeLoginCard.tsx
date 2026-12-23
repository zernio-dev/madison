'use client';

import { useState } from 'react';

import type { AgentLogin } from '@madison/core/madison/agent-login';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';

import { type OnSignedIn, useSignInWatch } from './claude-login-api';
import { ClaudeSignIn } from './ClaudeSignIn';

/**
 * The one "Log in to Claude" card of a chat: in place of the failed turn's error, and where the agent has no login. It goes on by
 * itself when the login works: `onSignedIn` sends the failed message again. Where the login works already when the card opens (an
 * old failure, after a reload), nothing is sent by itself: the card has Send again. With `past` it is the record of an older
 * failure, with nothing to do.
 */
export function ClaudeLoginCard({
  login,
  past = false,
  onSignedIn,
  className,
}: {
  login: AgentLogin;
  past?: boolean;
  onSignedIn?: OnSignedIn;
  className?: string;
}) {
  const [sending, setSending] = useState(false);
  const send: OnSignedIn = async (how) => {
    setSending(true);
    try {
      await onSignedIn?.(how);
    } finally {
      setSending(false);
    }
  };
  const { login: now, command, works } = useSignInWatch({ enabled: !past, follow: !past, proof: true, onSignedIn: send });
  return (
    <Card padding="md" className={className} role="group" aria-label="Log in to Claude">
      <p className="text-sm font-medium text-foreground">Log in to Claude</p>
      {past ? null : (
        <div className="mt-3">
          {works ? (
            onSignedIn ? (
              <Button type="button" size="sm" loading={sending} onClick={() => void send({ auto: false })}>
                Send again
              </Button>
            ) : null
          ) : (
            // The kind of login can change while the card is open.
            <ClaudeSignIn login={now?.state === 'needed' ? now : login} command={command} />
          )}
        </div>
      )}
    </Card>
  );
}

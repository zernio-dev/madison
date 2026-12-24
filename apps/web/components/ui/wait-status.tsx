'use client';

import { useSupportChat } from '@/components/shell/SupportChat';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { ErrorCircle, Info } from '@/components/ui/icons';
import { Spinner } from '@/components/ui/spinner';
import { useLasting } from '@/hooks/use-lasting';
import { ZERNIO_SUPPORT } from '@/libs/site-links';
import { cn } from '@/libs/utils/cn';

/** After this long, a wait says that it goes on. */
const SLOW_MS = 8 * 1000;
const SLOW = 'This takes longer than usual. Madison is still waiting for the answer.';
/** The id that a route puts after its text (packages/errors): support finds the error in the log with it. */
export const ERROR_ID = /\(Error ID: ([A-Z0-9]{8})\)/;

/** Whether two problems say the same to a person: each request that fails has an id of its own. */
export const sameProblem = (one: string, other: string | undefined): boolean =>
  one.replace(ERROR_ID, '') === other?.replace(ERROR_ID, '');

/**
 * A wait, on the row or under the form that it belongs to: a spinner with what Madison does now, and one more line once it takes long.
 * Draw it only while the wait runs. Without `text` (the button already says it) only the line of a slow wait shows.
 */
export function WaitStatus({
  text,
  slowText = SLOW,
  slowMs = SLOW_MS,
  className,
}: {
  text?: string;
  slowText?: string;
  slowMs?: number;
  className?: string;
}) {
  const slow = useLasting(true, slowMs);
  return (
    <div role="status" data-slot="wait-status" className={cn('space-y-1 text-sm text-muted-foreground empty:hidden', className)}>
      {text ? (
        <p className="flex items-center gap-2">
          <Spinner />
          <span className="min-w-0">{text}</span>
        </p>
      ) : null}
      {slow ? <p>{slowText}</p> : null}
    </div>
  );
}

/**
 * The one way to Zernio's support from a wait that failed: the support chat with the id of the error, and never its text. Where there is
 * no chat (self-hosted), Zernio's support page. `leave`: closes the dialog that it is in, which would keep the clicks from the chat.
 */
export function ContactSupport({ problem = '', leave }: { problem?: string; leave?: () => void }) {
  const openChat = useSupportChat();
  if (openChat)
    return (
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => {
          leave?.();
          openChat({ errorId: ERROR_ID.exec(problem)?.[1] });
        }}
      >
        Contact support
      </Button>
    );
  return (
    <Button asChild size="sm" variant="outline">
      <a href={ZERNIO_SUPPORT} target="_blank" rel="noopener noreferrer">
        Contact support
      </a>
    </Button>
  );
}

/**
 * A wait that ended with no result, in black and white: what happened, then Try again and Contact support. It stays until the person does
 * something. `way`: the one page where the person does what is missing, in place of Contact support. A page of Zernio opens beside Madison,
 * so Try again stays for after it. A page of Madison opens in this tab, and is the only button.
 */
export function WaitProblem({
  children,
  onRetry,
  retryText = 'Try again',
  way,
  leave,
  tone = 'danger',
}: {
  children: string;
  onRetry?: () => void;
  retryText?: string;
  way?: { text: string; href: string };
  leave?: () => void;
  tone?: 'danger' | 'info';
}) {
  const leaves = way?.href.startsWith('/') ?? false;
  return (
    <Callout
      icon={tone === 'info' ? Info : ErrorCircle}
      role={tone === 'info' ? 'status' : 'alert'}
      className="look-v2:text-foreground"
      actionBelow
      action={
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pt-1">
          {way ? (
            <Button asChild size="sm" variant="outline">
              <a href={way.href} {...(leaves ? {} : { target: '_blank', rel: 'noopener noreferrer' })}>
                {way.text}
              </a>
            </Button>
          ) : null}
          {onRetry && !leaves ? (
            <Button type="button" size="sm" variant="outline" onClick={onRetry}>
              {retryText}
            </Button>
          ) : null}
          {way ? null : <ContactSupport problem={children} leave={leave} />}
        </div>
      }
    >
      {children}
    </Callout>
  );
}

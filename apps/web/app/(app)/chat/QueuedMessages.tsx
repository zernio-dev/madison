'use client';

import { Clock, X } from '@/components/ui/icons';
import { Button } from '@/components/ui/button';
import { ErrorMark } from '@/components/ui/marks';
import { useAccess } from '../access';
import { describeQueued, type QueuedMessage } from './message-queue';

/**
 * The messages waiting for Madison's answer to end, in the order they will go. Each can be taken off before it goes.
 * One the service refused (`refusedId`) stays first, marked, until it is sent again or removed.
 */
export function QueuedMessages({
  messages,
  refusedId,
  onRetry,
  onRemove,
}: {
  messages: QueuedMessage[];
  refusedId: string | null;
  onRetry: () => void;
  onRemove: (id: string) => void;
}) {
  // The owner can take the right to send away while messages wait: the person can still read and remove them.
  const { canChat } = useAccess();
  if (messages.length === 0) return null;
  const one = messages.length === 1;
  return (
    <section aria-label="Queued messages" className="rounded-lg border border-border bg-muted/40 px-3 py-2">
      <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <Clock className="size-3" />
        {!canChat || messages[0]!.id === refusedId
          ? one
            ? '1 message waits'
            : `${messages.length} messages wait`
          : one
            ? 'Sends when Madison finishes'
            : `${messages.length} messages send in order when Madison finishes`}
      </p>
      <ol className="mt-1 space-y-0.5">
        {messages.map((message, index) => {
          const label = describeQueued(message.draft);
          return (
            <li key={message.id} className="flex items-center gap-2 text-sm">
              <span className="w-4 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{index + 1}</span>
              <span className="min-w-0 flex-1 truncate" title={label}>
                {label}
              </span>
              {canChat && message.id === refusedId ? (
                <>
                  <span className="shrink-0 text-xs text-foreground">
                    <ErrorMark />
                    Not sent
                  </span>
                  <Button type="button" variant="ghost" size="sm" onClick={onRetry} className="shrink-0">
                    Send again
                  </Button>
                </>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`Remove queued message ${index + 1}`}
                onClick={() => onRemove(message.id)}
                className="shrink-0 text-muted-foreground hover:text-foreground"
              >
                <X className="size-3.5" />
              </Button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

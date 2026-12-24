'use client';

import { useEffect } from 'react';

import { useSupportChat } from '@/components/shell/SupportChat';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorCircle, RefreshCw } from '@/components/ui/icons';
import { PAGE_BROKE } from '@/libs/missing-file';
import { ZERNIO_SUPPORT } from '@/libs/site-links';

/**
 * A page that broke: what happened, one way on, and support. An error of the server has a `digest`, the number of its line in the log
 * (instrumentation.ts): the person reads it as the error id. The error's own text is never on the page.
 */
export function BrokenPage({ error }: { error: { digest?: string; message?: string } }) {
  const openChat = useSupportChat();
  // A file of the page that is not there yet, right after a deploy: the page loads again by itself.
  useEffect(() => {
    window.dispatchEvent(new CustomEvent(PAGE_BROKE, { detail: error.message }));
  }, [error]);
  const errorId = error.digest;
  return (
    <div role="alert">
      <EmptyState
        icon={ErrorCircle}
        tone="danger"
        title={errorId ? 'Madison could not show this page' : 'This page stopped working'}
        message={errorId ? `Something went wrong. Try again in a minute. (Error ID: ${errorId})` : 'Reload the page to go on.'}
        // Not the boundary's `reset`: that draws the same failed answer of the server again.
        action={{ label: 'Reload', icon: RefreshCw, onClick: () => window.location.reload() }}
        secondaryAction={
          openChat ? { label: 'Contact support', onClick: () => openChat({ errorId }) } : { label: 'Contact support', href: ZERNIO_SUPPORT }
        }
      />
    </div>
  );
}

/** An address with nothing at it: a wrong link, or a thing that is deleted. */
export function MissingPage() {
  return (
    <EmptyState
      title="There is nothing at this address"
      message="The link is wrong, or what was here is deleted."
      action={{ label: 'Open Madison', href: '/' }}
    />
  );
}

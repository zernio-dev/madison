'use client';

import { useEffect, useState } from 'react';

import { INSTALL_COMMAND } from '@/lib/links';

/** The install command in a box, with a button that copies it. */
export function InstallCommand() {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(INSTALL_COMMAND);
      setCopied(true);
      if (process.env.NEXT_PUBLIC_ZERNIO_TRACKING_KEY) window.dispatchEvent(new Event('madison:install-copied'));
    } catch {
      // No clipboard (an old browser, or a page without permission): the command stays on screen to copy by hand.
    }
  }

  return (
    <div className="install">
      <code className="install__command">
        <span className="install__prompt" aria-hidden="true">
          $
        </span>
        <span>{INSTALL_COMMAND}</span>
      </code>
      <button type="button" className="install__copy" onClick={copy} aria-label="Copy the command">
        {copied ? (
          <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
            <path d="M2.667 8H4v1.333H2.667V8ZM4 9.333h1.333v1.334H4V9.333Zm1.333 1.334h1.334V12H5.333v-1.333ZM6.667 9.333H8v1.334H6.667V9.333ZM8 8h1.333v1.333H8V8Zm1.333-1.333h1.334V8H9.333V6.667Zm1.334-1.334H12v1.334h-1.333V5.333ZM12 4h1.333v1.333H12V4Z" />
          </svg>
        ) : (
          <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
            <path d="M5.33333 4H13.3333V5.33333H5.33333V4ZM2.66667 1.33333H10.6667V2.66667H2.66667V1.33333ZM4 5.33333H5.33333V13.3333H4V5.33333ZM1.33333 2.66667H2.66667V10.6667H1.33333V2.66667ZM5.33333 13.3333H13.3333V14.6667H5.33333V13.3333ZM13.3333 5.33333H14.6667V13.3333H13.3333V5.33333ZM10.6667 2.66667H12V4H10.6667V2.66667ZM2.66667 10.6667H4V12H2.66667V10.6667Z" />
          </svg>
        )}
      </button>
      <span className="sr-only" aria-live="polite">
        {copied ? 'Copied' : ''}
      </span>
    </div>
  );
}

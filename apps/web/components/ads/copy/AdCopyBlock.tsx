'use client';

import { useMemo } from 'react';
import type { CustomRendererProps } from 'streamdown';
import { AdCopy } from './AdCopy';
import { parseAdCopyBlock } from './ad-copy-block';

/**
 * A ```ad-copy fence in Madison's markdown, shown with the same copy view as the Ads tab and proposals. While the
 * fence streams it shows a placeholder; a block it cannot read shows as the plain text Madison wrote.
 */
export function AdCopyBlock({ code, isIncomplete }: CustomRendererProps) {
  const result = useMemo(() => (isIncomplete ? null : parseAdCopyBlock(code)), [code, isIncomplete]);
  if (!result) {
    return (
      <div role="status" className="my-3 rounded-lg border border-border px-3 py-2 text-xs text-muted-foreground">
        Writing ad copy…
      </div>
    );
  }
  if (!result.ok) {
    return (
      <pre
        data-ad-copy="plain"
        title={`Not shown as ad copy: ${result.reason}`}
        className="my-3 overflow-x-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-muted/40 px-3 py-2 font-mono text-xs text-foreground"
      >
        {code.trimEnd()}
      </pre>
    );
  }
  return (
    <section aria-label={result.title ?? 'Ad copy'} className="my-3 rounded-lg border border-border px-3 py-2.5">
      {result.title ? <p className="mb-2 text-xs font-medium text-muted-foreground">{result.title}</p> : null}
      <AdCopy model={result.model} />
    </section>
  );
}

import type { ReactNode } from 'react';

import { partsOf } from '@/libs/unseen-signs';

/**
 * A text that a person reads before they allow or publish it, with the code of each sign in it that does not show. `fileStart`: the
 * text is the start of a file, where a byte order mark is normal.
 */
export function ShownText({ text, fileStart }: { text: string; fileStart?: boolean }): ReactNode {
  return partsOf({ text, fileStart }).map((part, index) =>
    'text' in part ? (
      part.text
    ) : (
      <span key={index} className="mx-px whitespace-normal rounded-sm bg-foreground/10 px-1 font-mono text-[10px] text-foreground">
        {part.codes.join(' ')}
      </span>
    ),
  );
}

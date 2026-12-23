'use client';

import type { JSX, ReactNode } from 'react';

import { Info } from '@/components/ui/icons';
import { Tooltip } from '@/components/ui/tooltip';

export function InfoTip({ content }: { content: ReactNode }): JSX.Element {
  return (
    <Tooltip content={content}>
      <span aria-label="More info" role="img" className="inline-flex shrink-0 text-muted-foreground hover:text-foreground">
        <Info aria-hidden className="size-4" />
      </span>
    </Tooltip>
  );
}

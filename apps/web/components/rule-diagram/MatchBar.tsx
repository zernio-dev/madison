import type { ReactNode } from 'react';
import type { RuleMatch } from '@madison/core/madison/user-rules/contract';
import { cn } from '@/libs/utils/cn';

/** How the conditions of a group join: the word of the bar, and the sentence for the same thing. */
export const MATCH_WORDS: Record<RuleMatch, { bar: string; says: string }> = {
  all: { bar: 'AND', says: 'All of these must be true' },
  any: { bar: 'OR', says: 'One of these is enough' },
};

/** The bar down the side of a group of conditions, in the form and where a rule is shown. `children` stand above its word. */
export function MatchBar({ match, className, children }: { match: RuleMatch; className?: string; children?: ReactNode }) {
  return (
    <div
      className={cn(
        'flex w-8 shrink-0 flex-col items-center gap-1 rounded-md py-1',
        match === 'all' ? 'bg-muted text-foreground' : 'border border-border bg-card text-foreground',
        className,
      )}
    >
      {children}
      <span aria-hidden className="rotate-180 py-1 font-mono text-xs font-medium tracking-widest [writing-mode:vertical-rl]">
        {MATCH_WORDS[match].bar}
      </span>
    </div>
  );
}

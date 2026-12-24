import { usePageRuns } from '@/hooks/use-page-runs';
import { cn } from '@/libs/utils/cn';

import { ZernioLogo } from './ZernioLogo';

/**
 * The login button: black in the light theme and white in the dark one, `words` and then Zernio's logo, which reads "Zernio". Its corners
 * are Madison's (square, `rounded-md` under the v2 look), so it matches every other control.
 */
export function ZernioButton({ words, pending, onClick }: { words: string; pending: boolean; onClick: () => void }) {
  const runs = usePageRuns();
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={pending || !runs}
      aria-busy={pending || !runs}
      aria-label={`${words} Zernio`}
      className={cn(
        'inline-flex h-11 items-center justify-center gap-2 whitespace-nowrap rounded-md border border-transparent bg-foreground px-5 font-sans text-[16px] font-medium leading-6 text-background transition-colors duration-150 hover:bg-foreground/85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground disabled:cursor-wait',
        pending && 'opacity-80',
      )}
    >
      <span className="inline-flex items-baseline gap-[0.3em]">
        {words} <ZernioLogo className="h-[13.8px] w-auto" />
      </span>
    </button>
  );
}

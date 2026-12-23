import type { CSSProperties, ReactNode } from 'react';

import { MadisonLogo, PoweredByZernio } from './MadisonMark';

const GRID_CELL = 48;
const GRID_FADE = 'radial-gradient(ellipse 760px 760px at center, black 20%, transparent 75%)';

/**
 * Lines in the border colour (the element's `text-border`), drawn from the card's own corner so its 1px border lies on
 * them and never beside them: the card is 9 by 7 cells plus that 1px (433 by 337; 7 cells, 337, wide on a phone).
 */
const GRID_STYLE: CSSProperties = {
  backgroundImage:
    'linear-gradient(to right, currentColor 1px, transparent 1px), linear-gradient(to bottom, currentColor 1px, transparent 1px)',
  backgroundSize: `${GRID_CELL}px ${GRID_CELL}px`,
  maskImage: GRID_FADE,
  WebkitMaskImage: GRID_FADE,
};

/** The page around a signed-out card: the logo, the grid, one card, and "Powered by Zernio". The sign-in and waitlist pages use it. */
export function SignInFrame({ page, children }: { page: string; children: ReactNode }) {
  return (
    <main data-page={page} className="relative grid min-h-dvh place-items-center overflow-hidden bg-background px-4 py-24 sm:py-28">
      <MadisonLogo title="Madison" className="absolute top-10 left-1/2 z-10 h-4 -translate-x-1/2 sm:top-12" />
      <div className="relative w-[min(337px,100%)] sm:w-[433px]">
        <div aria-hidden className="pointer-events-none absolute -inset-[960px] text-border" style={GRID_STYLE} />
        <div className="relative flex min-h-[337px] flex-col justify-center rounded-lg border border-border bg-card p-6 text-center sm:p-10">
          {children}
        </div>
      </div>
      <a
        href="https://zernio.com"
        className="absolute bottom-6 left-1/2 sm:bottom-8 z-10 -translate-x-1/2 rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        <PoweredByZernio className="h-4" />
      </a>
    </main>
  );
}

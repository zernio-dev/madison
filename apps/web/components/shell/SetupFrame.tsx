import Link from 'next/link';
import type { ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { X } from '@/components/ui/icons';

import { MadisonLogo } from './MadisonMark';

/**
 * The page around the set-up: no sidebar and no menu of pages, only one column, with the logo over it and the
 * menu of the person, a quiet word, under it. On a wide
 * window the column has the left half and the cat the right one; on a narrower one the column is in the middle, with no picture.
 * `closes`: the app is open already, so the logo and a cross lead back to it. Until then there is nowhere else to go.
 */
export function SetupFrame({
  companyName,
  closes,
  menu,
  children,
}: {
  companyName: string | null;
  closes: boolean;
  menu: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1">
      <div className="relative flex min-w-0 flex-1 flex-col">
        <main id="app-content" className="min-h-0 flex-1 overflow-y-auto px-4 pt-12 pb-8 sm:px-6 sm:pt-[10vh] lg:px-8">
          <div className="mx-auto mb-6 flex w-full max-w-lg items-center justify-center gap-3 lg:justify-start">
            {/* A full load: another window can have finished the set-up, and a move of the router would keep this frame. */}
            <a href="/" aria-label="Madison" className="shrink-0 rounded-sm">
              <MadisonLogo className="h-4" />
            </a>
            {companyName ? (
              <p
                data-testid="company-name"
                title={companyName}
                className="min-w-0 truncate border-l border-border pl-3 text-sm text-muted-foreground"
              >
                {companyName}
              </p>
            ) : null}
          </div>
          {children}
        </main>
        <footer className="shrink-0 px-4 py-3 sm:px-6 lg:px-8">
          <div className="mx-auto flex w-full max-w-lg justify-center lg:justify-start">{menu}</div>
        </footer>
        {closes ? (
          <Button asChild size="icon" variant="ghost" className="absolute top-3 right-3">
            <Link href="/" aria-label="Close the set-up">
              <X aria-hidden />
            </Link>
          </Button>
        ) : null}
      </div>
      {/* A background, so a window that does not show it does not load it. */}
      <div
        aria-hidden
        data-testid="setup-picture"
        className="hidden w-1/2 shrink-0 bg-black bg-[url(/brand/setup-cat.webp)] bg-cover bg-center lg:block"
      />
    </div>
  );
}

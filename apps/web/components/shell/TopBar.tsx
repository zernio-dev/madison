'use client';

import Link from 'next/link';
import { Fragment, useId, type ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { PanelLeft } from '@/components/ui/icons';
import { useSidebar } from '@/components/ui/sidebar';

import { CornerBadge } from './CornerBadge';
import type { Crumb } from './nav';

/**
 * Where you are, after the sidebar toggle: the crumbs that open another page, then the page you are on. On a phone the
 * sidebar is a sheet that only this bar opens, and the page's name opens it too: people tap it looking for the menu.
 * The look follows Zernio's `components/dashboard/TopBar.tsx`, without the page extras (count, in-page crumb) no Madison page sets.
 * `badge` is the mark of the account menu, which is inside that sheet on a phone: the toggle shows it there.
 */
export function Breadcrumb({ trail, badge = null }: { trail: Crumb[]; badge?: ReactNode }) {
  const id = useId();
  const { toggleSidebar, isMobile, open, openMobile } = useSidebar();
  // A parent crumb with no `href` is left out, so every grey crumb is clickable.
  const crumbs = trail.filter(({ href }, index) => href || index === trail.length - 1);
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <Button
        variant="ghost"
        size="inline"
        onClick={toggleSidebar}
        id={`${id}-toggle`}
        aria-label="Toggle sidebar"
        aria-labelledby={isMobile && badge ? `${id}-toggle ${id}-badge` : undefined}
        aria-expanded={isMobile ? openMobile : open}
        className="shrink-0 text-muted-foreground look-v2:hover:bg-transparent hover:text-foreground max-lg:-ml-3 max-lg:-mr-3 max-lg:size-12"
      >
        <span className="relative inline-flex">
          <PanelLeft className="max-lg:size-6" />
          {isMobile && badge ? <CornerBadge id={`${id}-badge`}>{badge}</CornerBadge> : null}
        </span>
      </Button>
      <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 type-pixel-14 text-foreground">
        {crumbs.map(({ name, href }, index) => {
          const current = index === crumbs.length - 1;
          return (
            <Fragment key={index}>
              {index > 0 && (
                <span aria-hidden className="text-muted-foreground">
                  /
                </span>
              )}
              {href && !current ? (
                <Link href={href} className="truncate text-muted-foreground transition-colors hover:text-foreground">
                  {name}
                </Link>
              ) : isMobile ? (
                <Button
                  variant="ghost"
                  size="inline"
                  onClick={toggleSidebar}
                  aria-current="page"
                  aria-expanded={openMobile}
                  className="min-w-0 justify-start hover:bg-transparent look-v2:hover:bg-transparent"
                >
                  <span className="truncate">{name}</span>
                </Button>
              ) : (
                <span className="truncate" aria-current="page">
                  {name}
                </span>
              )}
            </Fragment>
          );
        })}
      </nav>
    </div>
  );
}

/** The bar's frame: as high as the sidebar head, so their rules meet, on the shell's cream, as in Zernio's app. */
export function TopBarFrame({ children }: { children: ReactNode }) {
  return (
    <header className="flex h-(--size-shell-bar) max-lg:h-12 shrink-0 items-center gap-1.5 border-b border-border bg-sidebar px-(--size-page-gutter)">
      {children}
    </header>
  );
}

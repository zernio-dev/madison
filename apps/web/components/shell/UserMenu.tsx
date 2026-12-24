'use client';

import Link from 'next/link';
import { useId, useState, type ReactNode } from 'react';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Download, LifeBuoy, LogOut, Settings } from '@/components/ui/icons';
import { useSidebar } from '@/components/ui/sidebar';
import { usePageRuns } from '@/hooks/use-page-runs';
import { ZERNIO_SUPPORT } from '@/libs/site-links';
import { cn } from '@/libs/utils/cn';

import { CornerBadge } from './CornerBadge';
import { SETTINGS_NAV, YOUR_DATA_NAV } from './nav';
import { useSupportChat } from './SupportChat';
import { ThemeMenuRow } from './ThemeMenuRow';

/** `email` is empty when there is none to show (a self-hosted owner whose Zernio key gives no email). */
export type ShellUser = { name: string; email: string; image?: string | null };

/** Folded to icons the sidebar keeps only the avatar; the name, the email and the sign-out button come back with it. */
const HIDDEN_WHEN_FOLDED = 'group-data-[collapsible=icon]:hidden';

/** "Ana Example" reads "AE", "staff" reads "S"; the email stands in for a missing name. */
export function initialsOf({ name, email }: Pick<ShellUser, 'name' | 'email'>): string {
  const words = (name.trim() || email.split('@')[0] || '?').split(/[\s._-]+/).filter(Boolean);
  return (
    words
      .slice(0, 2)
      .map((word) => word.charAt(0).toUpperCase())
      .join('') || '?'
  );
}

/** The Zernio profile picture, or the initials when there is none or it does not load. */
function UserAvatar({ user, className }: { user: ShellUser; className?: string }) {
  const [broken, setBroken] = useState(false);
  const base = cn(
    'inline-flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-full border border-border bg-muted text-xs font-medium text-foreground',
    className,
  );
  if (user.image && !broken) {
    // eslint-disable-next-line @next/next/no-img-element
    return (
      <img src={user.image} alt="" referrerPolicy="no-referrer" onError={() => setBroken(true)} className={cn(base, 'object-cover')} />
    );
  }
  return (
    <span aria-hidden className={base}>
      {initialsOf(user)}
    </span>
  );
}

/**
 * Who is signed in, at the foot of the sidebar: the avatar with the whole name and the email, all one button that opens the
 * menu (Settings, the theme, the support chat when there is one, sign out). Nothing else shares the row, so the name keeps the full width. A folded sidebar shows only the avatar.
 * `settingsBadge` marks Settings when something there needs the person: on its row, and on the avatar while the menu is closed.
 */
export function UserMenu({
  placement = 'sidebar',
  user,
  settings,
  settingsBadge,
  yourData,
  support,
  signingOut,
  onSignOut,
}: {
  /** `setup`: at the foot of the set-up, only the word Account, and the menu opens over it. */
  placement?: 'sidebar' | 'setup';
  user: ShellUser;
  settings: boolean;
  settingsBadge: ReactNode;
  yourData: boolean;
  /** Links to Zernio's support page where there is no support chat. */
  support: boolean;
  signingOut: boolean;
  onSignOut: () => void;
}) {
  const id = useId();
  const { isMobile, setOpenMobile } = useSidebar();
  const openSupportChat = useSupportChat();
  const runs = usePageRuns();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          disabled={!runs}
          aria-busy={!runs || undefined}
          id={`${id}-button`}
          aria-label={`Account of ${user.name || user.email}`}
          // Its own name, then the name of the mark when there is one.
          aria-labelledby={`${id}-button ${id}-badge`}
          title={[user.name, user.email].filter(Boolean).join(' · ')}
          className="flex min-w-0 items-center gap-2 rounded-md px-0.5 py-1 text-left outline-hidden hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0"
        >
          {placement === 'setup' ? (
            <span className="text-sm text-muted-foreground">Account</span>
          ) : (
            <>
              <span className="relative inline-flex shrink-0">
                <UserAvatar user={user} />
                <CornerBadge id={`${id}-badge`}>{settingsBadge}</CornerBadge>
              </span>
              <span className={cn('flex min-w-0 flex-1 flex-col', HIDDEN_WHEN_FOLDED)}>
                <span className="truncate text-sm text-foreground">{user.name}</span>
                {user.email ? <span className="type-caption truncate text-muted-foreground">{user.email}</span> : null}
              </span>
            </>
          )}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side={placement === 'setup' || isMobile ? 'top' : 'right'}
        align={placement === 'setup' ? 'start' : 'end'}
        // The button has an id of its own, so Radix does not find it for the name of the menu.
        aria-labelledby={`${id}-button`}
        className="min-w-56"
      >
        <DropdownMenuLabel className="flex min-w-0 flex-col">
          <span className="truncate text-foreground">{user.name}</span>
          {user.email ? <span className="truncate text-xs font-normal text-muted-foreground">{user.email}</span> : null}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {settings ? (
          // On a phone this menu is in the nav sheet: a tap closes it, also on the Settings page itself (the path does not change then).
          <DropdownMenuItem asChild onSelect={() => setOpenMobile(false)}>
            <Link href={SETTINGS_NAV.href}>
              <Settings aria-hidden />
              {/* The space parts the two names for a screen reader. */}
              {SETTINGS_NAV.label} {settingsBadge}
            </Link>
          </DropdownMenuItem>
        ) : null}
        {yourData ? (
          <DropdownMenuItem asChild onSelect={() => setOpenMobile(false)}>
            <Link href={YOUR_DATA_NAV.href}>
              <Download aria-hidden />
              {YOUR_DATA_NAV.label}
            </Link>
          </DropdownMenuItem>
        ) : null}
        <ThemeMenuRow />
        <DropdownMenuSeparator />
        {openSupportChat ? (
          <DropdownMenuItem
            onSelect={() => {
              // On a phone this menu is in the nav sheet, which would keep the taps and the focus from the chat.
              setOpenMobile(false);
              openSupportChat();
            }}
          >
            <LifeBuoy aria-hidden />
            Chat with support
          </DropdownMenuItem>
        ) : support ? (
          <DropdownMenuItem asChild>
            <a href={ZERNIO_SUPPORT} target="_blank" rel="noopener noreferrer">
              <LifeBuoy aria-hidden />
              Contact support
            </a>
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem disabled={signingOut} onSelect={onSignOut}>
          <LogOut aria-hidden />
          Log out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

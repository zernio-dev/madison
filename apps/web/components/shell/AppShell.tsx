'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ComponentProps, type ReactNode } from 'react';

import { Activity, BookOpen, ListChecks, Megaphone, MessageSquare, Rocket } from '@/components/ui/icons';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  useSidebar,
} from '@/components/ui/sidebar';
import { toast } from '@/components/ui/sonner';
import { SIGN_OUT_FAILED, signOutHere } from '@/libs/auth/leave';
import { cn } from '@/libs/utils/cn';

import { NoticeSlotProvider } from './NoticeBar';
import { CatMark, MadisonLogo } from './MadisonMark';
import { ACCOUNTS_NAV, APP_NAV, appTrail, isNavActive, SETUP_NAV, type AppNavLabel } from './nav';
import { SetupFrame } from './SetupFrame';
import { Breadcrumb, TopBarFrame } from './TopBar';
import { UserMenu, type ShellUser } from './UserMenu';

const NAV_ICONS: Record<AppNavLabel, typeof Activity> = {
  Monitoring: Activity,
  Rules: ListChecks,
  Chat: MessageSquare,
  Brain: BookOpen,
  'Ad accounts': Megaphone,
  'Set up': Rocket,
};

// Row styles from Zernio's app shell, so the sidebar reads the same as in Zernio's app.
const NAV_ROW = 'group/navitem relative transition-colors';
const ACTIVE_ROW = 'bg-sidebar-accent!';
const IDLE_ROW = 'bg-transparent! hover:bg-accent! hover:text-foreground focus-visible:bg-accent!';

/** On a phone the nav is a sheet over the page: a move to another page (also back and forward) closes it. */
function CloseMobileNavOnMove({ pathname }: { pathname: string }) {
  const { setOpenMobile } = useSidebar();
  useEffect(() => setOpenMobile(false), [pathname, setOpenMobile]);
  return null;
}

/** A link in the nav sheet closes it, also when it goes to the page already open (the path does not change then). */
function NavLink({ onClick, ...props }: ComponentProps<typeof Link>) {
  const { setOpenMobile } = useSidebar();
  return (
    <Link
      {...props}
      onClick={(event) => {
        setOpenMobile(false);
        onClick?.(event);
      }}
    />
  );
}

export function AppShell({
  user,
  settingsBadge = null,
  settingsTab = false,
  accountsTab = false,
  accountsBadge = null,
  setupTab = false,
  setupOnly = false,
  yourData = false,
  companyName = null,
  signedOutTo = '/',
  updateButton = null,
  children,
}: {
  user: ShellUser;
  /** The company's name, under the Madison name in the sidebar. Nothing is shown in its place when there is none. */
  companyName?: string | null;
  /** Shows Settings in the account menu, with this on its row, on the avatar and on a phone's menu button: the product app, for the person who does its set-up. */
  settingsBadge?: ReactNode;
  /** Shows Settings in the account menu with no mark: a hosted Madison with many workspaces (its Members). */
  settingsTab?: boolean;
  /** Shows Ad accounts in the nav: the product app. */
  accountsTab?: boolean;
  /** What is beside Ad accounts, for the person who can act on it. */
  accountsBadge?: ReactNode;
  /** Shows "Set up" first in the nav: the product app, whose set-up was never done. */
  setupTab?: boolean;
  /** The set-up is not finished: no page of the app is reachable, only the set-up and the menu of the person. */
  setupOnly?: boolean;
  /** Shows Your data in the account menu: an owner of a hosted workspace, while Settings is not there yet. */
  yourData?: boolean;
  /** Where Sign out leaves to: the sign-in page, or the public site of the cloud app. */
  signedOutTo?: string;
  /** Over the person at the foot of the sidebar: the owner of a self-hosted Madison, when there is a newer release. */
  updateButton?: ReactNode;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const [signingOut, setSigningOut] = useState(false);
  const [notices, setNotices] = useState<HTMLElement | null>(null);
  const trail = appTrail(pathname);
  // The set-up has a page of its own, with no app around it, also when a person opens it again later.
  const onSetup = setupOnly || pathname === SETUP_NAV.href;
  const signOut = async () => {
    setSigningOut(true);
    try {
      await signOutHere();
    } catch {
      toast.error(SIGN_OUT_FAILED);
      setSigningOut(false);
      return;
    }
    window.location.assign(signedOutTo);
  };

  const userMenu = (
    <UserMenu
      placement={onSetup ? 'setup' : 'sidebar'}
      user={user}
      settings={!setupOnly && Boolean(settingsBadge || settingsTab)}
      settingsBadge={setupOnly ? null : settingsBadge}
      yourData={setupOnly && yourData}
      support={setupOnly}
      signingOut={signingOut}
      onSignOut={() => void signOut()}
    />
  );

  return (
    // Narrower than Zernio's 240px `size/sidebar`: Madison's nav is six short entries.
    <SidebarProvider
      data-surface="dashboard"
      data-page-canvas="background"
      className="h-dvh min-h-0 flex-col overflow-hidden bg-background font-sans text-foreground [--size-sidebar:200px]"
    >
      {/* The notices of a page (NoticeBar), over the sidebar and the top bar. */}
      <div ref={setNotices} className="relative z-20 max-h-1/2 shrink-0 overflow-y-auto bg-background" />
      {onSetup ? (
        <SetupFrame companyName={companyName} closes={!setupOnly} menu={userMenu}>
          <NoticeSlotProvider value={notices}>{children}</NoticeSlotProvider>
        </SetupFrame>
      ) : (
        <div className="relative flex min-h-0 flex-1">
          {/* The sidebar fills what the notices leave, not the window. */}
          <Sidebar collapsible="icon" className="absolute h-full border-r border-border">
            <SidebarHeader>
              <NavLink href="/" aria-label="Madison" className={cn('flex items-center px-2', companyName ? 'h-5' : 'h-8')}>
                {/* Folded to icons, the wordmark would spill over the top bar's toggle: the cat of the tab icon stands in for it, so the
                  link is never an invisible spot. */}
                <MadisonLogo className="h-3.5 group-data-[collapsible=icon]:hidden" />
                <CatMark className="hidden size-4 group-data-[collapsible=icon]:block" />
              </NavLink>
              {/* Under the name, as text of its own: the link keeps its one name. Folded to icons, there is no room for it. */}
              {companyName ? (
                <p
                  data-testid="company-name"
                  title={companyName}
                  className="-mt-1.5 truncate px-2 text-xs leading-4 text-muted-foreground group-data-[collapsible=icon]:hidden"
                >
                  {companyName}
                </p>
              ) : null}
            </SidebarHeader>
            <SidebarContent className="overflow-x-hidden">
              <SidebarGroup className="overflow-x-hidden p-0">
                <SidebarMenu>
                  {[...(setupTab ? [SETUP_NAV] : []), ...APP_NAV, ...(accountsTab ? [ACCOUNTS_NAV] : [])].map(({ href, label }) => {
                    const Icon = NAV_ICONS[label];
                    const active = isNavActive(pathname, href);
                    return (
                      <SidebarMenuItem key={href}>
                        <SidebarMenuButton
                          asChild
                          isActive={active}
                          tooltip={label}
                          className={cn(NAV_ROW, active ? ACTIVE_ROW : IDLE_ROW)}
                        >
                          <NavLink href={href} aria-current={active ? 'page' : undefined}>
                            <Icon aria-hidden className="size-4 shrink-0" />
                            <span>{label}</span>
                            {href === ACCOUNTS_NAV.href ? accountsBadge : null}
                          </NavLink>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    );
                  })}
                </SidebarMenu>
              </SidebarGroup>
            </SidebarContent>
            <SidebarFooter>
              {updateButton}
              {userMenu}
            </SidebarFooter>
          </Sidebar>
          <CloseMobileNavOnMove pathname={pathname} />
          <SidebarInset className="min-h-0 overflow-hidden">
            <TopBarFrame>
              <Breadcrumb trail={trail} badge={settingsBadge} />
            </TopBarFrame>
            <div id="app-content" className="min-h-0 flex-1 overflow-y-auto bg-sidebar p-(--size-page-gutter)">
              <NoticeSlotProvider value={notices}>{children}</NoticeSlotProvider>
            </div>
          </SidebarInset>
        </div>
      )}
    </SidebarProvider>
  );
}

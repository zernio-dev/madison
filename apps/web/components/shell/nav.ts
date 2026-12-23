// The areas Madison had in Zernio's app, each now its own page, and Rules.
// Icons are picked in AppShell, so this list stays free of React and testable in Node.
export const APP_NAV = [
  { href: '/', label: 'Monitoring' },
  { href: '/chat', label: 'Chat' },
  { href: '/rules', label: 'Rules' },
  { href: '/brain', label: 'Brain' },
] as const;

/** The ad accounts that Madison works on. A self-hosted Madison and each workspace of the cloud have it. */
export const ACCOUNTS_NAV = { href: '/ad-accounts', label: 'Ad accounts' } as const;

/** A self-hosted Madison and each workspace of the cloud have it: a row of the account menu (UserMenu), not of the nav. */
export const SETTINGS_NAV = { href: '/settings', label: 'Settings' } as const;

/** The set-up steps of the product app (self-hosted, or a workspace of the cloud): first in the nav until the set-up is done, then only a link in Settings. */
export const SETUP_NAV = { href: '/setup', label: 'Set up' } as const;

/** The export and the delete of a hosted workspace, for its owner, until the set-up is finished: then they are in Settings. */
export const YOUR_DATA_NAV = { href: '/setup/your-data', label: 'Your data' } as const;

export type AppNavLabel = (typeof APP_NAV)[number]['label'] | (typeof ACCOUNTS_NAV)['label'] | (typeof SETUP_NAV)['label'];

export function isNavActive(pathname: string, href: string): boolean {
  if (href === '/') return pathname === '/';
  return pathname === href || pathname.startsWith(`${href}/`);
}

export interface Crumb {
  name: string;
  href?: string;
}

/**
 * Where a page sits, for the top bar's breadcrumb, as Zernio's app names its Madison pages: the section; a report sits
 * under Chat, whose crumb opens the chat page (the report's own back link opens its conversation).
 */
export function appTrail(pathname: string): Crumb[] {
  if (pathname.startsWith('/reports/')) return [{ name: 'Chat', href: '/chat' }, { name: 'Report' }];
  const section = [...APP_NAV, ACCOUNTS_NAV, SETTINGS_NAV, SETUP_NAV].find(({ href }) => isNavActive(pathname, href));
  return [{ name: section?.label ?? 'Madison' }];
}

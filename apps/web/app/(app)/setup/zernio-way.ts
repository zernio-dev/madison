'use client';

import { usePathname } from 'next/navigation';

import { rightsAgain, ZERNIO_PAGES, type ZernioPage } from '@madison/core/madison/setup/connect-contract';

/**
 * The text of a refusal and its link. Settings is closed until the set-up is finished: there, the page itself has the connection with Zernio.
 * A refusal by rights has no link there: the connection works, so the page would come back as it is. `again`: the button over the ad accounts
 * that connects Zernio again, where the set-up shows one. Without it the text names no such way.
 */
export function useZernioWay(
  refusal: { text: string; page?: ZernioPage } | null | undefined,
  again?: string,
): { text: string; way?: { text: string; href: string } } {
  const inSetup = usePathname() === '/setup';
  const text = refusal?.text ?? '';
  if (!refusal?.page) return { text };
  const { text: name, href } = ZERNIO_PAGES[refusal.page];
  if (refusal.page === 'rights' || refusal.page === 'settingsRights') {
    if (!inSetup) return { text: `${text} ${rightsAgain()}`, way: { text: name, href } };
    return { text: again ? `${text} ${rightsAgain(again)}` : text };
  }
  return { text, way: inSetup && href.startsWith('/') ? { text: ZERNIO_PAGES.connection.text, href: '/setup' } : { text: name, href } };
}

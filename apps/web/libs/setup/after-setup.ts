import { returnAddress } from '@/libs/addresses';

/**
 * The page that a person asked for before the set-up was finished (`/setup?next=`): it opens after the last step. This tab keeps it,
 * because the logins at Zernio and at the ad platforms come back to the set-up without it.
 */
const ASKED = 'madison.setup.next';

/** An address of the app, but not one of the set-up itself. It is read again at the end: anybody can write a link with a `next`. */
const pageOf = (value: unknown): string | null => {
  const page = returnAddress(value);
  return page && !/^\/setup(?=[/?]|$)/.test(page) ? page : null;
};

export function keepAskedPage(value: unknown): void {
  const page = pageOf(value);
  try {
    if (page) window.sessionStorage.setItem(ASKED, page);
  } catch {
    // No storage in this browser: the set-up ends at Monitoring.
  }
}

/** Where the app opens after the last step: the page asked for, once, else Monitoring. */
export function takeAskedPage(): string {
  try {
    const page = pageOf(window.sessionStorage.getItem(ASKED));
    window.sessionStorage.removeItem(ASKED);
    return page ?? '/';
  } catch {
    return '/';
  }
}

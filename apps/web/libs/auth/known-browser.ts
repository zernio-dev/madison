/**
 * This browser signed in with Zernio before, and the workspace needs no login of Zernio from a sign-in: the next one asks only who the
 * person is, and gives no new access to ads. The cookie is of the browser, not of the person: logging out takes it away, and a login of
 * somebody whose workspace was never connected goes on to the full one (cloud-zernio.ts).
 */
const NAME = 'madison_zernio_known';
const SECONDS = 365 * 24 * 60 * 60;

export const isKnownBrowser = (cookie: string | null | undefined): boolean => (cookie ?? '').split(/;\s*/).includes(`${NAME}=1`);

/** The cookie that says it, or that takes it back. */
export const knownBrowserCookie = (known: boolean, { secure }: { secure: boolean }): string =>
  `${NAME}=${known ? '1' : ''}; Path=/api/auth; Max-Age=${known ? SECONDS : 0}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;

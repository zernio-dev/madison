/** The request header in which the gate (proxy.ts) tells a page its own address, for the way back after a login. */
export const PAGE_ADDRESS = 'x-madison-page';

/**
 * The request header in which the gate says that `/` is the login page for this request. next.config.ts then shows app/login there, at the same
 * address. The gate writes or drops it itself at `/`, whatever the browser sends. It does not rewrite on its own: with `next start -H 127.0.0.1`
 * Next takes its `localhost` for another site, and sends the browser round.
 */
export const SHOWS_LOGIN = 'x-madison-login';

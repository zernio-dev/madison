/** Set by the website for all of its hosts (apps/landing/lib/tracking.ts): the visitor's id of Zernio's tag, and a yes to the measuring. */
const VISITOR_COOKIE = '_zid';
const YES_COOKIE = 'madison_ads';
const VISITOR_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The EEA, the UK and Switzerland, with their parts that have a code of their own; `XX` and `T1` are Cloudflare's codes for "not known" and
 * Tor. The website has the same list, and a test holds them together.
 */
export const ASK_FIRST = new Set(
  (
    'AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IT LT LU LV MT NL PL PT RO SE SI SK IS LI NO GB CH ' + 'AX GF GP MF MQ RE YT SJ EU XX T1'
  ).split(' '),
);

/** Who the ads can have brought. `saidYes` is false where nobody has to choose. */
export interface Visitor {
  id: string;
  country: string | null;
  saidYes: boolean;
}

/**
 * The visitor of the website behind a request, or null for one that must not be reported: no visit there, a no (which removes the
 * cookies), or no yes where the visitor chooses first. A country that is not known counts as one of those.
 */
export function visitorOf(headers: Headers | null | undefined): Visitor | null {
  const cookies = (headers?.get('cookie') ?? '').split(/;\s*/);
  const id = cookies.find((one) => one.startsWith(`${VISITOR_COOKIE}=`))?.slice(VISITOR_COOKIE.length + 1);
  if (!id || !VISITOR_ID.test(id)) return null;
  const saidYes = cookies.includes(`${YES_COOKIE}=yes`);
  // Cloudflare sets this header itself: a caller cannot choose it.
  const code = headers?.get('cf-ipcountry')?.trim().toUpperCase() ?? '';
  const known = /^[A-Z]{2}$/.test(code) && code !== 'XX';
  if (!saidYes && (!known || ASK_FIRST.has(code))) return null;
  return { id, country: known ? code : null, saidYes };
}

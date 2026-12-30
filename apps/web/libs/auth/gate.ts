/**
 * What opens without a login. Everything else that the app serves needs a session (proxy.ts), so a new page is closed until its
 * address is added here. `/` is not on the list: proxy.ts shows the login page there to a visitor. Only whole addresses, as the browser
 * sends them: another way to write one (`/%77aitlist`, `/waitlist/x`) is closed.
 */
export const PUBLIC_PAGES: ReadonlySet<string> = new Set([
  // A person who logs in and gets no workspace has no session.
  '/waitlist',
  // The last page after the delete of a workspace, which ended the session.
  '/workspace-deleted',
]);

/** The MCP address of a self-hosted Madison (app/mcp): a program calls it, with a key and no session, and it answers 401 or 404 itself. */
export const KEY_ADDRESS = '/mcp';

/** The files that Next makes from app/ for the browser tab and for a shared link. */
export const PUBLIC_FILES: ReadonlySet<string> = new Set([
  '/favicon.ico',
  '/icon.svg',
  '/apple-icon.png',
  '/opengraph-image.png',
  '/twitter-image.png',
]);

/** The folders of public/, and Next's own files. No page may have one of these names (__tests__/proxy.test.ts). */
export const PUBLIC_FOLDERS = ['/_next/', '/agent-logos/', '/brand/', '/demo-brain/', '/platform-logos/'] as const;

/** An encoded slash, backslash, dot or percent sign: a server behind the gate could read another address in it. */
const TWO_READINGS = /\\|%(?:2f|5c|2e|25)/i;

/** Whether an address opens without a session. It takes the path as it came, not decoded. */
export function opensWithoutSession(path: string): boolean {
  if (PUBLIC_PAGES.has(path) || PUBLIC_FILES.has(path) || path === KEY_ADDRESS) return true;
  return PUBLIC_FOLDERS.some((folder) => path.startsWith(folder)) && !TWO_READINGS.test(path);
}

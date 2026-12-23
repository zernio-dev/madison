/** Zernio's own pages: the privacy policy and the terms of the hosted Madison are Zernio's. Its sign-in page and Settings link both. */
export const ZERNIO_PRIVACY = 'https://zernio.com/privacy-policy';
export const ZERNIO_TERMS = 'https://zernio.com/tos';

/** Where a person gets help when the support chat is off or cannot open (components/shell/SupportChat.tsx). */
export const ZERNIO_SUPPORT = 'https://zernio.com/support';

/**
 * The public site of a hosted Madison, where a person of the cloud app lands after signing out: the app's own address without its
 * `app.` (`https://app.<site>` → `https://<site>`). An address of another form has no such site: the sign-in page (`/`).
 */
export function publicSiteOf(appUrl: string | undefined): string {
  if (!appUrl) return '/';
  try {
    const { protocol, hostname } = new URL(appUrl);
    if (protocol !== 'https:' || !hostname.startsWith('app.') || hostname.split('.').length < 3) return '/';
    return `https://${hostname.slice('app.'.length)}`;
  } catch {
    return '/';
  }
}

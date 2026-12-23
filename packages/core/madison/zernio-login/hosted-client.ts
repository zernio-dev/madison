import type { ZernioOAuthClient } from './client';

type Settings = Record<string, string | undefined>;

/**
 * The one client of a hosted Madison (MADISON_MODE=cloud) at Zernio, which every workspace's login belongs to: two secrets of the
 * web app, the scheduler and the chats. Null when one is missing.
 */
export function hostedZernioClient(settings: Settings): (ZernioOAuthClient & { clientSecret: string }) | null {
  const clientId = settings.ZERNIO_LOGIN_CLIENT_ID?.trim();
  const clientSecret = settings.ZERNIO_LOGIN_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  return { zernioUrl: settings.ZERNIO_URL || 'https://zernio.com', clientId, clientSecret };
}

/** The client of a stored login: only the one that made it can renew or end it. */
export const hostedClientOf =
  (settings: Settings) =>
  (clientId: string): ZernioOAuthClient | null => {
    const client = hostedZernioClient(settings);
    return client?.clientId === clientId ? client : null;
  };

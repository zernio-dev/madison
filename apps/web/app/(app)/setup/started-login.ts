import type { MadisonPlatform } from '@madison/core/madison/config';

/**
 * The login of an ad platform that this browser started and that has no result yet. The page keeps it while the person is on the login
 * page, so that the row can say how it ended also when they press Back, close the login, or open Madison in another tab. It holds no
 * secret and decides nothing: the state only asks Madison's server, which checks the person and its own record of the login.
 */
export interface StartedLogin {
  state: string;
  platform: MadisonPlatform;
  /** A Reconnect of a login whose ad account is chosen already: nothing to choose after it. */
  again: boolean;
  /** The page has said that it was not finished. It is kept: another tab can still finish it. */
  told?: boolean;
}

const KEY = 'madison-ads-login';
/** As the server's own record (TTL_MS of libs/setup/pending-connects.ts): after it the login is over. */
const TTL_MS = 60 * 60 * 1000;

function put(value: object): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(value));
  } catch {
    // A browser that stores nothing: the way back still carries the state.
  }
}

export const rememberLogin = (login: StartedLogin): void => put({ ...login, at: Date.now() });

/** The login has a result. Only this one goes: another may have started since. */
export function forgetLogin(state: string): void {
  if (startedLogin()?.state === state) put({});
}

/** The page says once that the login was not finished. */
export function markTold(state: string): void {
  const login = startedLogin();
  if (login?.state === state) rememberLogin({ ...login, told: true });
}

export function startedLogin(): StartedLogin | null {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? 'null') as (Partial<StartedLogin> & { at?: number }) | null;
    if (!kept || typeof kept.state !== 'string' || typeof kept.at !== 'number' || Date.now() - kept.at > TTL_MS) return null;
    if (kept.platform !== 'google' && kept.platform !== 'meta') return null;
    return { state: kept.state, platform: kept.platform, again: kept.again === true, told: kept.told === true };
  } catch {
    return null;
  }
}

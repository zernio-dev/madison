// No import here: db/roles.ts runs in plain node and reads the mode too.

type Env = Record<string, string | undefined>;

// Not every runtime has a `process.env` (the scheduler also runs where it does not): there it is self-hosted, as before.
const processEnv = (): Env => (typeof process === 'undefined' ? {} : process.env);

/**
 * The kind of install, from MADISON_MODE. `self-hosted` is the default (also when it is empty): one workspace, so a self-hosted
 * install and the single hosted one work as before. `cloud`: a hosted Madison with many workspaces. The settings check
 * (packages/config) refuses any other word before an app starts; here it throws, so a typo never runs as the wrong mode.
 * Spaces around the word are trimmed, as the check trims them.
 */
export type MadisonMode = 'self-hosted' | 'cloud';

export function madisonMode(settings: Env = processEnv()): MadisonMode {
  const mode = (settings.MADISON_MODE ?? '').trim();
  if (mode === '' || mode === 'self-hosted') return 'self-hosted';
  if (mode === 'cloud') return 'cloud';
  throw new Error(`MADISON_MODE must be self-hosted or cloud, not "${mode}"`);
}

/** A hosted Madison with many workspaces: MADISON_MODE=cloud. */
export function cloudMode(settings: Env = processEnv()): boolean {
  return madisonMode(settings) === 'cloud';
}

/**
 * Which Madison this is, for the parts that differ (the web app's set-up and sign-in). `self-hosted`: one person's own install,
 * with local sign-in (MADISON_AUTH=local). `cloud`: the hosted Madison with many workspaces (MADISON_MODE=cloud, any other
 * sign-in). `hosted`: the single hosted Madison of one company, with Log in with Zernio. Self-hosted and cloud are the same
 * product app; only the hosted one has no set-up steps. A wrong MADISON_MODE, which the
 * settings check refuses at start, reads as `hosted` here.
 */
export type InstallKind = 'self-hosted' | 'cloud' | 'hosted';

export function installKind(settings: Env = processEnv()): InstallKind {
  if (settings.MADISON_AUTH === 'local') return 'self-hosted';
  try {
    return cloudMode(settings) ? 'cloud' : 'hosted';
  } catch {
    return 'hosted';
  }
}

import type pg from 'pg';

/**
 * Postgres refuses a new session when its connection slots are all taken (SQLSTATE 53300: "too many clients", or
 * "remaining connection slots are reserved for roles with the SUPERUSER attribute"). For the deploy's own logins
 * (the migrations, its checks, the smoke test's session) that is a wait, not a refusal: connections of the app close
 * within seconds to minutes.
 */
export function isNoFreeConnection(error: unknown): boolean {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  return code === '53300' || /remaining connection slots are reserved|too many clients/i.test(String(message ?? ''));
}

/** All the database's slots stayed taken: a message of its own, so that no one reads it as a refused check. */
export class NoFreeConnectionError extends Error {
  constructor(waitedMs: number) {
    super(
      `The database has no free connection: every slot of its max_connections stayed taken for ${Math.round(waitedMs / 1000)} s. Nothing was checked or changed.`,
    );
    this.name = 'NoFreeConnectionError';
  }
}

/** The waits between tries: about 2 minutes in all. */
const FREE_CONNECTION_WAITS_MS = [5_000, 10_000, 15_000, 20_000, 30_000, 40_000];

/**
 * Connects a client from `open` (a pg.Client cannot connect twice, so each try is a new one), and waits and tries again
 * while the database has no free slot. Any other error is thrown at once.
 */
export async function connectWhenFree(
  open: () => pg.Client,
  {
    waits = FREE_CONNECTION_WAITS_MS,
    sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    log = (line: string) => console.error(line),
  }: { waits?: number[]; sleep?: (ms: number) => Promise<void>; log?: (line: string) => void } = {},
): Promise<pg.Client> {
  let waited = 0;
  for (let attempt = 0; ; attempt++) {
    const client = open();
    // A session that Postgres ends is otherwise an uncaught 'error' event.
    client.on('error', () => {});
    try {
      await client.connect();
      return client;
    } catch (error) {
      await client.end().catch(() => {});
      if (!isNoFreeConnection(error)) throw error;
      const wait = waits[attempt];
      if (wait === undefined) throw new NoFreeConnectionError(waited);
      log(`The database has no free connection; trying again in ${wait / 1000} s`);
      await sleep(wait);
      waited += wait;
    }
  }
}

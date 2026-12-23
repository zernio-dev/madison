import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const STAFF = 'postgres://staff:pass@hyperdrive-staff.local:5432/madison';
const OTHER = 'postgres://staff:pass@hyperdrive-staff-2.local:5432/madison';

/** What the check query answers: the staff login's membership of madison_tenant and its superuser flag. */
let login: { held: boolean; super: boolean } = { held: false, super: false };
type FakeDb = { options: { connectionString: string; max?: number }; execute: ReturnType<typeof vi.fn> };

// A fake database per pool: no Postgres needed, and each one says on which connection string and with what size it opened.
vi.mock('drizzle-orm/node-postgres', () => ({
  drizzle: (pool: { options: { connectionString: string; max?: number } }) => ({
    options: { connectionString: pool.options.connectionString, max: pool.options.max },
    execute: vi.fn(async () => ({ rows: [login] })),
  }),
}));

let getStaffDb: typeof import('../pg').getStaffDb;
let withRequestDatabase: typeof import('../../db/request-database').withRequestDatabase;

beforeEach(async () => {
  // Fresh modules: the process pool and the time of the last check are kept per process.
  vi.resetModules();
  ({ getStaffDb } = await import('../pg'));
  ({ withRequestDatabase } = await import('../../db/request-database'));
  login = { held: false, super: false };
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const onWorkers = () => vi.stubGlobal('navigator', { userAgent: 'Cloudflare-Workers' });
const APP = 'postgres://app:pass@hyperdrive.local:5432/madison';

describe('getStaffDb on Workers', () => {
  it('two requests do not share a staff connection: each has its own pool of 1, on the staff binding', async () => {
    onWorkers();
    const [a, again] = await withRequestDatabase(APP, async () => [await getStaffDb(), await getStaffDb()], STAFF);
    const b = await withRequestDatabase(APP, () => getStaffDb(), STAFF);
    expect(a).toBe(again);
    expect(b).not.toBe(a);
    // One check for all three calls: the second call of a request and the next request keep the first one's pass.
    expect((a as unknown as FakeDb).execute).toHaveBeenCalledTimes(1);
    expect((b as unknown as FakeDb).execute).not.toHaveBeenCalled();
    expect((a as unknown as FakeDb).options).toEqual({ connectionString: STAFF, max: 1 });
    expect((b as unknown as FakeDb).options).toEqual({ connectionString: STAFF, max: 1 });
  });

  it('two requests at the same time each keep their own', async () => {
    onWorkers();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const slow = withRequestDatabase(
      APP,
      async () => {
        const before = await getStaffDb();
        await gate;
        return [before, await getStaffDb()];
      },
      STAFF,
    );
    const fast = withRequestDatabase(APP, () => getStaffDb(), STAFF);
    const fastDb = await fast;
    release();
    const [before, after] = await slow;
    expect(before).toBe(after);
    expect(fastDb).not.toBe(before);
  });

  it('a request without the staff binding is refused, and so is a staff read outside a request, even with the URL set', async () => {
    onWorkers();
    vi.stubEnv('MADISON_STAFF_DATABASE_URL', STAFF);
    await expect(withRequestDatabase(APP, () => getStaffDb())).rejects.toThrow('HYPERDRIVE_STAFF binding) is not set');
    await expect(getStaffDb()).rejects.toThrow('runs only inside withRequestDatabase');
  });

  it('checks the login once a minute across requests, and again after that', async () => {
    onWorkers();
    vi.useFakeTimers({ now: new Date('2026-12-21T12:00:00Z') });
    const first = (await withRequestDatabase(APP, () => getStaffDb(), STAFF)) as unknown as FakeDb;
    const second = (await withRequestDatabase(APP, () => getStaffDb(), STAFF)) as unknown as FakeDb;
    expect(first.execute).toHaveBeenCalledTimes(1);
    expect(second.execute).not.toHaveBeenCalled();
    login = { held: true, super: false };
    vi.setSystemTime(new Date('2026-12-21T12:01:00Z'));
    await expect(withRequestDatabase(APP, () => getStaffDb(), STAFF)).rejects.toThrow('held by row-level security');
  });

  it('a second staff login has its own check, also on the second call of a request', async () => {
    onWorkers();
    await withRequestDatabase(APP, async () => [await getStaffDb(), await getStaffDb()], STAFF);
    login = { held: true, super: false };
    await expect(withRequestDatabase(APP, async () => [await getStaffDb(), await getStaffDb()], OTHER)).rejects.toThrow(
      'held by row-level security',
    );
    await expect(
      withRequestDatabase(
        APP,
        async () => {
          await getStaffDb().catch(() => undefined);
          return getStaffDb();
        },
        OTHER,
      ),
    ).rejects.toThrow('held by row-level security');
  });
});

describe('getStaffDb on a server', () => {
  it('keeps one pool per process on MADISON_STAFF_DATABASE_URL', async () => {
    vi.stubEnv('MADISON_STAFF_DATABASE_URL', STAFF);
    const a = await getStaffDb();
    expect(await getStaffDb()).toBe(a);
    expect((a as unknown as FakeDb).options.connectionString).toBe(STAFF);
  });

  it('refuses a held login, a superuser (with its own message) and a login that gives no answer', async () => {
    vi.stubEnv('MADISON_STAFF_DATABASE_URL', STAFF);
    login = { held: true, super: false };
    await expect(getStaffDb()).rejects.toThrow('held by row-level security');
    login = { held: true, super: true };
    await expect(getStaffDb()).rejects.toThrow('is a superuser');
    login = undefined as unknown as typeof login;
    await expect(getStaffDb()).rejects.toThrow('gave no answer');
    login = { held: false, super: false };
    await expect(getStaffDb()).resolves.toBeDefined();
  });
});

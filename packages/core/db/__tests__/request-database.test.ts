import { describe, expect, it, vi } from 'vitest';
import { requestDatabase, withRequestDatabase } from '../request-database';

const HYPERDRIVE = 'postgres://user:pass@hyperdrive.local:5432/madison';

describe('requestDatabase', () => {
  it('is undefined outside a request scope, so getDb() keeps the process pool', () => {
    const open = vi.fn(() => ({}));
    expect(requestDatabase(open)).toBeUndefined();
    expect(open).not.toHaveBeenCalled();
  });

  it('opens one database per request, on first use, with the scope connection string', async () => {
    const open = vi.fn((connectionString: string) => ({ connectionString }));
    const first = await withRequestDatabase(HYPERDRIVE, async () => {
      const a = requestDatabase(open);
      await Promise.resolve();
      expect(requestDatabase(open)).toBe(a);
      return a;
    });
    expect(first).toEqual({ connectionString: HYPERDRIVE });
    expect(open).toHaveBeenCalledOnce();
  });

  it('never gives one request the database of another, even when they overlap', async () => {
    const open = vi.fn((connectionString: string) => ({ connectionString }));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const slow = withRequestDatabase(HYPERDRIVE, async () => {
      const before = requestDatabase(open);
      await gate;
      return [before, requestDatabase(open)];
    });
    const fast = withRequestDatabase(HYPERDRIVE, async () => requestDatabase(open));
    const other = await fast;
    release();
    const [before, after] = await slow;
    expect(before).toBe(after);
    expect(other).not.toBe(before);
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('refuses an empty connection string instead of falling back to the process pool', () => {
    expect(() => withRequestDatabase('', () => 1)).toThrow('no connection string');
  });
});

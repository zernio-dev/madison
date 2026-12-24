import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ZernioApi } from '../../zernio-api';

import { parseCompanyConfig } from '../company-schema';
import { adAccountName, forgetAdAccountNames, rememberAdAccountName } from '../setup/ad-account-list';
import { runInWorkspaceContext } from '../workspace-context-store';

const row = (platformAdAccountId: string, name: string | null) => ({
  platformAdAccountId,
  name,
  businessName: null,
  currency: 'USD',
  timezone: 'UTC',
});
const list = (rows: ReturnType<typeof row>[], nextCursor: string | null = null) => ({ data: rows, pagination: { nextCursor } });
const get = vi.fn<(path: string, query: Record<string, unknown>) => Promise<unknown>>();
const zernio = { get: (path: string, query: Record<string, unknown>) => get(path, query) } as unknown as ZernioApi;
const MINUTE = 60 * 1000;

beforeEach(() => {
  get.mockReset();
  forgetAdAccountNames();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe('adAccountName', () => {
  it('asks the list of the connection, with the platform of its ad accounts, and reads every page', async () => {
    get.mockResolvedValueOnce(list([row('1', 'First')], 'next')).mockResolvedValueOnce(list([row('Act_9', 'Example Shop')]));
    expect(await adAccountName(zernio, 'meta', 'conn-1', 'Act_9')).toBe('Example Shop');
    expect(get.mock.calls.map(([path, query]) => [path, query.connectionId, query.platform, query.cursor])).toEqual([
      ['/ad-accounts', 'conn-1', 'facebook', undefined],
      ['/ad-accounts', 'conn-1', 'facebook', 'next'],
    ]);
  });
  it('matches a Google id with no dashes', async () => {
    get.mockResolvedValue(list([row('123-456-7890', 'Example Shop')]));
    expect(await adAccountName(zernio, 'google', 'conn-1', '1234567890')).toBe('Example Shop');
  });
  it('does not wait for a slow list: null at once, and the name when the read ends', async () => {
    let finish!: (answer: unknown) => void;
    get.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const waiting = adAccountName(zernio, 'google', 'conn-1', '123', 3000);
    await vi.advanceTimersByTimeAsync(3000);
    expect(await waiting).toBeNull();
    finish(list([row('123', 'Example Shop')]));
    await vi.advanceTimersByTimeAsync(0);
    expect(await adAccountName(zernio, 'google', 'conn-1', '123')).toBe('Example Shop');
    expect(get).toHaveBeenCalledTimes(1);
  });
  it('waits one time only for a slow list: the next looks answer null at once while it runs, and the timer is cleared', async () => {
    let finish!: (answer: unknown) => void;
    get.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const first = adAccountName(zernio, 'google', 'conn-1', '123', 3000);
    await vi.advanceTimersByTimeAsync(3000);
    expect(await first).toBeNull();
    expect(await adAccountName(zernio, 'google', 'conn-1', '123', 3000)).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    expect(get).toHaveBeenCalledTimes(1);
    finish(list([row('123', 'Example Shop')]));
    await vi.advanceTimersByTimeAsync(0);
    expect(await adAccountName(zernio, 'google', 'conn-1', '123')).toBe('Example Shop');
  });
  it('keeps a good name for one more minute when the refresh fails, and looks again for an id that the list does not hold after 1 minute', async () => {
    get.mockResolvedValueOnce(list([row('123', 'Example Shop')]));
    await adAccountName(zernio, 'google', 'conn-1', '123');
    await vi.advanceTimersByTimeAsync(11 * MINUTE);
    get.mockRejectedValue(new Error('Zernio did not answer'));
    expect(await adAccountName(zernio, 'google', 'conn-1', '123')).toBe('Example Shop');
    expect(await adAccountName(zernio, 'google', 'conn-1', '123')).toBe('Example Shop');
    expect(get).toHaveBeenCalledTimes(2);

    get.mockReset();
    get.mockResolvedValue(list([row('other', 'Example Other')]));
    expect(await adAccountName(zernio, 'google', 'conn-1', '777')).toBeNull();
    await adAccountName(zernio, 'google', 'conn-1', '777');
    expect(get).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(61 * 1000);
    await adAccountName(zernio, 'google', 'conn-1', '777');
    expect(get).toHaveBeenCalledTimes(2);
  });
  it('gives the name that is out of date, and not the login, while a slow refresh runs', async () => {
    get.mockResolvedValueOnce(list([row('123', 'Example Shop')]));
    await adAccountName(zernio, 'google', 'conn-1', '123');
    await vi.advanceTimersByTimeAsync(11 * MINUTE);
    get.mockReturnValue(new Promise(() => {}));
    const slowLook = adAccountName(zernio, 'google', 'conn-1', '123', 3000);
    await vi.advanceTimersByTimeAsync(3000);
    expect(await slowLook).toBe('Example Shop');
    expect(await adAccountName(zernio, 'google', 'conn-1', '123', 3000)).toBe('Example Shop');
  });
  it('tries again after a slow read that failed', async () => {
    let fail!: (error: Error) => void;
    get.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
    );
    const first = adAccountName(zernio, 'google', 'conn-1', '123', 3000);
    await vi.advanceTimersByTimeAsync(3000);
    expect(await first).toBeNull();
    fail(new Error('Zernio did not answer'));
    await vi.advanceTimersByTimeAsync(61 * 1000);
    get.mockResolvedValue(list([row('123', 'Example Shop')]));
    expect(await adAccountName(zernio, 'google', 'conn-1', '123')).toBe('Example Shop');
  });
  it('starts a new read when one never ends, as when a hosted Madison is stopped in the middle of it', async () => {
    get.mockReturnValueOnce(new Promise(() => {}));
    const first = adAccountName(zernio, 'google', 'conn-1', '123', 3000);
    await vi.advanceTimersByTimeAsync(3000);
    expect(await first).toBeNull();
    get.mockResolvedValue(list([row('123', 'Example Shop')]));
    // A long list can still end: the page does not ask for it again.
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(await adAccountName(zernio, 'google', 'conn-1', '123', 3000)).toBeNull();
    expect(get).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(await adAccountName(zernio, 'google', 'conn-1', '123', 3000)).toBe('Example Shop');
    expect(get).toHaveBeenCalledTimes(2);
  });
  it('a read that ends after the cache was forgotten does not remove the read that came after it', async () => {
    let finishOld!: (answer: unknown) => void;
    let failOld!: (error: Error) => void;
    get.mockReturnValueOnce(
      new Promise((resolve) => {
        finishOld = resolve;
      }),
    );
    void adAccountName(zernio, 'google', 'conn-1', '123', 3000);
    forgetAdAccountNames();
    get.mockReturnValueOnce(new Promise(() => {}));
    void adAccountName(zernio, 'google', 'conn-1', '123', 3000);
    finishOld(list([row('123', 'Example Old')]));
    await vi.advanceTimersByTimeAsync(3000);
    // The second read is still the one that is on: a look joins it, and no third request starts.
    expect(await adAccountName(zernio, 'google', 'conn-1', '123', 3000)).toBeNull();
    expect(get).toHaveBeenCalledTimes(2);

    forgetAdAccountNames();
    get.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        failOld = reject;
      }),
    );
    void adAccountName(zernio, 'google', 'conn-1', '555', 3000);
    forgetAdAccountNames();
    get.mockReturnValueOnce(new Promise(() => {}));
    void adAccountName(zernio, 'google', 'conn-1', '555', 3000);
    failOld(new Error('Zernio did not answer'));
    await vi.advanceTimersByTimeAsync(3000);
    expect(await adAccountName(zernio, 'google', 'conn-1', '555', 3000)).toBeNull();
    expect(get).toHaveBeenCalledTimes(4);
  });
  it('a read that was forgotten does not write into the cache of the next test', async () => {
    let finish!: (answer: unknown) => void;
    get.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    void adAccountName(zernio, 'google', 'conn-1', '123', 3000);
    forgetAdAccountNames();
    finish(list([row('123', 'Example Old')]));
    await vi.advanceTimersByTimeAsync(0);
    get.mockResolvedValue(list([row('123', 'Example New')]));
    expect(await adAccountName(zernio, 'google', 'conn-1', '123')).toBe('Example New');
  });
  it('shares one read between calls that come at the same time', async () => {
    get.mockResolvedValue(list([row('123', 'Example Shop')]));
    const names = await Promise.all([adAccountName(zernio, 'google', 'conn-1', '123'), adAccountName(zernio, 'google', 'conn-1', '123')]);
    expect(names).toEqual(['Example Shop', 'Example Shop']);
    // A read that ends in time leaves no timer behind.
    expect(vi.getTimerCount()).toBe(0);
    expect(get).toHaveBeenCalledTimes(1);
  });
  it('keeps a name for 10 minutes, and tries again after 1 minute when there is none or Zernio did not answer', async () => {
    get.mockResolvedValue(list([row('123', 'Example Shop')]));
    await adAccountName(zernio, 'google', 'conn-1', '123');
    await vi.advanceTimersByTimeAsync(9 * MINUTE);
    await adAccountName(zernio, 'google', 'conn-1', '123');
    expect(get).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    await adAccountName(zernio, 'google', 'conn-1', '123');
    expect(get).toHaveBeenCalledTimes(2);

    get.mockReset();
    get.mockRejectedValue(new Error('Zernio did not answer'));
    expect(await adAccountName(zernio, 'google', 'conn-1', '999')).toBeNull();
    await adAccountName(zernio, 'google', 'conn-1', '999');
    expect(get).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(61 * 1000);
    await adAccountName(zernio, 'google', 'conn-1', '999');
    expect(get).toHaveBeenCalledTimes(2);
  });
  it('takes the name of the choice at once, and a later choice of the same platform has its own name', async () => {
    rememberAdAccountName('google', 'conn-1', '111', ' Example One ');
    rememberAdAccountName('google', 'conn-1', '222', 'Example Two');
    expect(await adAccountName(zernio, 'google', 'conn-1', '111')).toBe('Example One');
    expect(await adAccountName(zernio, 'google', 'conn-1', '222')).toBe('Example Two');
    expect(get).not.toHaveBeenCalled();
  });
  it('keeps the name for the workspace that read it: another one with the same ids asks with its own key', async () => {
    const company = parseCompanyConfig({ raw: {}, source: 'the test' });
    const nameIn = (workspaceId: string) =>
      runInWorkspaceContext({ workspaceId, company, zernioKey: null }, () => adAccountName(zernio, 'google', 'conn-1', '111'));
    get.mockResolvedValueOnce(list([row('111', 'Example One')])).mockResolvedValueOnce(list([]));
    expect([await nameIn('acme'), await nameIn('other'), await nameIn('acme')]).toEqual(['Example One', null, 'Example One']);
    expect(get).toHaveBeenCalledTimes(2);
  });
  it('looks again after 1 minute for a choice that came with no name', async () => {
    rememberAdAccountName('google', 'conn-1', '111', null);
    get.mockResolvedValue(list([row('111', 'Example One')]));
    expect(await adAccountName(zernio, 'google', 'conn-1', '111')).toBeNull();
    await vi.advanceTimersByTimeAsync(61 * 1000);
    expect(await adAccountName(zernio, 'google', 'conn-1', '111')).toBe('Example One');
  });
});

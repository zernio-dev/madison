import { afterEach, describe, expect, it, vi } from 'vitest';
import { listAdSetNames, placeAdChanges, setZernioReads, zernioReads, type ZernioReads } from '../index';
import { findMetaObjects } from '../../madison/repositories/meta-objects.repository';
import type { MadisonDb } from '../../madison/types';

const fakeReads = (): ZernioReads => ({
  listAdSetNames: vi.fn(async () => new Map([['g1', 'Ad set A']])),
  findMetaObjects: vi.fn(async () => ({
    adSetOfAd: new Map(),
    campaignOfAdSet: new Map(),
    adSetNames: new Map(),
    campaignNames: new Map(),
  })),
  placeAdChanges: vi.fn(async () => []),
});

afterEach(() => {
  setZernioReads(undefined);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('Zernio reads', () => {
  it('go through the reads this runtime registered', async () => {
    const reads = fakeReads();
    setZernioReads(reads);
    const names = await listAdSetNames({ accountId: 'a', platformAdAccountId: '1234567890', platformAdSetIds: ['g1'] });
    expect(names.get('g1')).toBe('Ad set A');
    await placeAdChanges([]);
    await findMetaObjects({} as MadisonDb, { customerId: 'act_1', adIds: ['ad1'], adSetIds: [] });
    expect(reads.placeAdChanges).toHaveBeenCalledWith([]);
    expect(reads.findMetaObjects).toHaveBeenCalledWith({ customerId: 'act_1', adIds: ['ad1'], adSetIds: [] });
  });

  it('fail loudly when none are registered and there is no key', async () => {
    vi.stubEnv('ZERNIO_STAFF_API_KEY', '');
    vi.stubEnv('ZERNIO_API_KEY', '');
    await expect(placeAdChanges([])).rejects.toThrow('ZERNIO_STAFF_API_KEY');
  });

  it('give no names of ad groups without a key, so that the feed shows their ids', async () => {
    vi.stubEnv('ZERNIO_STAFF_API_KEY', '');
    vi.stubEnv('ZERNIO_API_KEY', '');
    await expect(listAdSetNames({ accountId: 'a', platformAdAccountId: 'p', platformAdSetIds: ['g1'] })).resolves.toEqual(new Map());
  });

  it("read Zernio's API with the key when none are registered", async () => {
    vi.stubEnv('ZERNIO_STAFF_API_KEY', 'sk_staff');
    vi.stubEnv('ZERNIO_URL', 'https://zernio.test');
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ adSets: [] })));
    vi.stubGlobal('fetch', fetchImpl);
    await zernioReads().listAdSetNames({ accountId: 'a', platformAdAccountId: 'p', platformAdSetIds: ['g1'] });
    expect(String(fetchImpl.mock.calls[0][0])).toMatch(/^https:\/\/zernio\.test\/api\/v1\/ads\/ad-sets\?/);
  });

  it('prefer a later registration over the reads from the environment', async () => {
    vi.stubEnv('ZERNIO_STAFF_API_KEY', 'sk_staff');
    const fromEnv = zernioReads();
    const reads = fakeReads();
    setZernioReads(reads);
    expect(zernioReads()).toBe(reads);
    expect(zernioReads()).not.toBe(fromEnv);
  });
});

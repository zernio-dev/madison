import { afterEach, describe, expect, it, vi } from 'vitest';

import { withRequestWorkspace } from '@madison/core/db/client';
import { brainStore, hasCloudBrainStore, setCloudBrainStore } from '@madison/core/madison/brain/store';
import { R2BrainStore } from '@madison/core/madison/brain/store/r2';
import { FakeR2 } from '@madison/core/madison/brain/store/__tests__/fake-r2';
import { workspaceBrainStore, workspaceStores } from '@madison/core/madison/workspace-exit/stores';

const h = vi.hoisted(() => ({ loadWorkspaceLimits: vi.fn(), pageStaff: vi.fn() }));
vi.mock('@madison/core/limits/page-staff', () => ({ pageStaff: h.pageStaff }));
vi.mock('@madison/core/limits/pg', () => ({ loadWorkspaceLimits: h.loadWorkspaceLimits }));

import { setCloudSweepQueue } from '@madison/core/madison/services/sweep-queue';
import { hasRulesQueue, orderRules, setCloudRulesQueue } from '@madison/core/madison/setup/rules-queue';
import { registerCloudStores, workspaceStorageCaps } from './cloud-stores';

afterEach(() => {
  setCloudBrainStore(null);
  setCloudSweepQueue(null);
  setCloudRulesQueue(null);
});

describe('the queue of the checks', () => {
  it('also takes an order for alerts, as one JSON message with nothing added', async () => {
    registerCloudStores({});
    expect(hasRulesQueue()).toBe(false);
    const sendBatch = vi.fn(async () => {});
    registerCloudStores({ SWEEPS: { sendBatch } });
    const at = '2026-12-24T09:00:00.000Z';
    const order = {
      v: 1,
      make: 'rules',
      workspaceId: 'w1',
      customerId: '123',
      at,
      picked: true,
      usualOn: null,
      isNew: false,
      check: false,
    } as const;
    expect(await orderRules(order)).toBe(true);
    expect(sendBatch.mock.calls).toEqual([[[{ body: order, contentType: 'json' }]]]);
  });
});

describe('registerCloudStores', () => {
  it('registers no brain store without a BRAIN binding', () => {
    registerCloudStores({});
    expect(hasCloudBrainStore()).toBe(false);
  });

  it("gives the R2 store of the request's workspace, and none outside a request", async () => {
    registerCloudStores({ BRAIN: new FakeR2() });
    expect(hasCloudBrainStore()).toBe(true);
    await expect(brainStore()).rejects.toMatchObject({ status: 403 });
    const store = await withRequestWorkspace('w1', () => brainStore());
    expect(store).toBeInstanceOf(R2BrainStore);
    expect((store as R2BrainStore).workspaceId).toBe('w1');
  });
});

describe('the files of a workspace, by its id', () => {
  it('are what the join of an invite asks for: a workspace with no file, and one with any', async () => {
    const bucket = new FakeR2();
    registerCloudStores({ BRAIN: bucket });
    expect(await workspaceBrainStore()!.hasFiles('w1')).toBe(false);
    await bucket.put('ws/w1/chat-homes/a.tar.zst', 'x');
    expect(await workspaceBrainStore()!.hasFiles('w1')).toBe(true);
    // Another workspace whose id starts the same.
    expect(await workspaceBrainStore()!.hasFiles('w')).toBe(false);
  });
});

describe('the stores of the export and the delete of a workspace', () => {
  it('are both there only with both bindings, and reach the named workspace only', async () => {
    const bucket = new FakeR2();
    bucket.seed('ws/w1/brain/a.md', 'a');
    bucket.seed('ws/w2/brain/a.md', 'b');
    registerCloudStores({ BRAIN: bucket });
    expect(workspaceStores()).toBeNull();
    const destroyWorkspace = vi.fn(async () => {});
    const chatEvents = vi.fn(async () => []);
    const getByName = vi.fn(() => ({ destroyWorkspace, chatEvents }) as never);
    registerCloudStores({ BRAIN: bucket, WORKSPACE: { getByName } });
    const stores = workspaceStores()!;
    await stores.state.destroy('w1');
    expect(getByName).toHaveBeenCalledWith('w1');
    expect(destroyWorkspace).toHaveBeenCalledWith('w1');
    await stores.state.chatEvents('w1', 'c1', 7);
    expect(chatEvents).toHaveBeenCalledWith('w1', 'c1', 7);
    await stores.brain.deleteAll('w1');
    expect([...bucket.objects.keys()]).toEqual(['ws/w2/brain/a.md']);
  });
});

describe('workspaceStorageCaps', () => {
  it('tells staff how full the brain is, in MB and in files', async () => {
    const MB = 1024 * 1024;
    await workspaceStorageCaps.seen!('w1', { used: { bytes: 30 * MB, files: 7 }, max: { bytes: 50 * MB, files: 100 } });
    expect(h.pageStaff.mock.calls).toEqual([
      ['w1', { cap: 'storageMb', used: 30, max: 50 }, 'month'],
      ['w1', { cap: 'brainFiles', used: 7, max: 100 }, 'month'],
    ]);
    // A change that found no room must not take the alert of the month from a brain that is full later.
    h.pageStaff.mockClear();
    await workspaceStorageCaps.seen!('w1', { used: { bytes: 60 * MB, files: 7 }, max: { bytes: 50 * MB, files: 100 }, refused: true });
    expect(h.pageStaff.mock.calls.map(([, , window]) => window)).toEqual(['day', 'day']);
  });

  it("gives the workspace's own caps in bytes, and fails closed with no row", async () => {
    h.loadWorkspaceLimits.mockResolvedValue({ status: 'active', caps: { storageMb: 50, fileMb: 2 }, overrides: {} });
    expect(await workspaceStorageCaps.maxBytes('w1')).toBe(50 * 1024 * 1024);
    expect(await workspaceStorageCaps.maxFileBytes('w1')).toBe(2 * 1024 * 1024);
    expect(h.loadWorkspaceLimits.mock.calls[0]?.slice(0, 2)).toEqual([undefined, 'w1']);
    expect(await workspaceStorageCaps.deleted!('w1')).toBe(false);
    h.loadWorkspaceLimits.mockResolvedValue({ status: 'deleting', caps: { storageMb: 50, fileMb: 2 }, overrides: {} });
    expect(await workspaceStorageCaps.deleted!('w1')).toBe(true);
    h.loadWorkspaceLimits.mockResolvedValue({ status: 'suspended', caps: { storageMb: 50, fileMb: 2 }, overrides: {} });
    const suspended = { status: 403, message: expect.stringMatching(/^This workspace is suspended/) };
    await expect(workspaceStorageCaps.maxFileBytes('w1')).rejects.toMatchObject(suspended);
    // Its files stay readable, with the page of the storage, and may be deleted. A new one is refused.
    const bucket = new FakeR2();
    bucket.seed('ws/w1/brain/knowledge/a.md', 'a');
    const store = new R2BrainStore({ bucket, workspaceId: 'w1', caps: workspaceStorageCaps });
    expect(await store.storage()).toMatchObject({ largest: [{ path: 'knowledge/a.md' }] });
    const etag = (await store.list()).get('knowledge/a.md')!.etag;
    const change = { author: 'a@example.org', subject: 'x', source: 'chat' as const };
    const added = {
      ...change,
      writes: [{ path: 'knowledge/b.md', data: new TextEncoder().encode('b') }],
      deletes: [],
      base: { 'knowledge/b.md': null },
    };
    await expect(store.publish(added)).rejects.toMatchObject(suspended);
    await store.publish({ ...change, writes: [], deletes: ['knowledge/a.md'], base: { 'knowledge/a.md': etag } });
    expect((await store.list()).size).toBe(0);
    expect(await workspaceStorageCaps.deleted!('w1')).toBe(false);
    h.loadWorkspaceLimits.mockResolvedValue(null);
    await expect(workspaceStorageCaps.maxBytes('w1')).rejects.toMatchObject({ status: 403 });
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@madison/core/api/errors';
import { brainStore, hasCloudBrainStore, setCloudBrainStore } from '../index';
import { R2BrainStore } from '../r2';
import { FakeR2 } from './fake-r2';

afterEach(() => {
  setCloudBrainStore(null);
  vi.unstubAllEnvs();
});

describe('brainStore', () => {
  it('gives the folder store on a self-hosted install', async () => {
    vi.stubEnv('MADISON_MODE', '');
    expect(hasCloudBrainStore()).toBe(false);
    expect((await brainStore()).kind).toBe('folder');
  });

  it('refuses in the cloud until the resolver is registered, then gives the R2 store', async () => {
    vi.stubEnv('MADISON_MODE', 'cloud');
    const error = (await brainStore().catch((caught: unknown) => caught)) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(503);
    setCloudBrainStore(async () => new R2BrainStore({ bucket: new FakeR2(), workspaceId: 'w1' }));
    expect((await brainStore()).kind).toBe('r2');
  });
});

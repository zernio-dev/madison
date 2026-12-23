import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { cloudMode } from '../../install-mode';
import { folderBrainStore } from './folder';
import type { BrainStore } from './types';

/**
 * The brain store of a request in the cloud: the R2 store of the signed-in person's workspace. The cloud's entry point registers
 * it once (setCloudBrainStore); it reads the workspace from the session on the server, checks that the person is a member, and
 * gives `new R2BrainStore({ bucket, workspaceId })`, with the Worker's brain bucket binding. Nothing of the request names the workspace.
 */
export type CloudBrainStoreResolver = () => Promise<BrainStore>;

let cloud: CloudBrainStoreResolver | null = null;

/** For the cloud's entry point only (MADISON_MODE=cloud). A self-hosted Madison never calls it, and keeps its folder. */
export function setCloudBrainStore(resolver: CloudBrainStoreResolver | null): void {
  cloud = resolver;
}

/** True when this install keeps the brain in R2 (the cloud). */
export const hasCloudBrainStore = (): boolean => cloud !== null;

/**
 * The store of this request: the folder of a self-hosted Madison, or the workspace's R2 store in the cloud. A cloud install
 * whose entry point has not registered its resolver gets a 503: it never falls back to a folder on the host.
 */
export async function brainStore(): Promise<BrainStore> {
  if (cloud) return cloud();
  if (cloudMode())
    throw new ApiError({ code: ErrorCodes.TEMPORARILY_UNAVAILABLE, status: 503, message: 'The brain store of this Madison is not ready' });
  return folderBrainStore;
}

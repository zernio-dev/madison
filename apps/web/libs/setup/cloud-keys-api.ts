import { z } from 'zod';

import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { getDb, withWorkspace } from '@madison/core/db/client';
import { type MembersDb, roleOf } from '@madison/core/madison/members/members';
import { readCloudKeys } from '@madison/core/madison/setup/cloud-keys';
import { CLOUD_KEY_NAMES, type CloudKeys } from '@madison/core/madison/setup/cloud-keys-contract';

import { requireStaffApi } from '@/libs/auth';
import { isCloudMode } from '@/libs/auth/cloud-staff';

import { offersZernioLogin } from './zernio-connect-config';

/** The name in the path of `api/settings/keys/[name]`. */
export const cloudKeyParamsSchema = z.object({ name: z.enum(CLOUD_KEY_NAMES) });

/** The key routes are of a hosted workspace only: a self-hosted Madison has its set-up's key pages. Before any gate. */
export function requireCloudKeys(): void {
  if (!isCloudMode())
    throw new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'This Madison has no workspace keys' });
}

/**
 * What the page may know of the workspace's keys: each one's state and last 4 characters, and whether this person may change them
 * (an owner: the rule of `requireSettingsChange`, which the routes that change them apply). Never a key. The Zernio login is left out
 * where there is none, and none can be made.
 */
export async function cloudKeysAnswer(): Promise<CloudKeys> {
  const { workspaceId, userId } = await requireStaffApi();
  const [{ zernioLogin, ...keys }, role] = await Promise.all([
    readCloudKeys(getDb, process.env, userId),
    withWorkspace(workspaceId, (db) => roleOf(db as unknown as MembersDb, workspaceId, userId)),
  ]);
  const shown = zernioLogin.state !== 'none' || offersZernioLogin();
  return { ...keys, ...(shown ? { zernioLogin } : {}), canChange: role === 'owner' };
}

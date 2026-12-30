import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { withWorkspace } from '@madison/core/db/client';
import { hasCloudBrainStore } from '@madison/core/madison/brain/store';
import { type MembersDb, roleOf } from '@madison/core/madison/members/members';

import { notOwnPage, ownPageOrigin } from '@/libs/api/own-page';
import { requireStaffApi } from '@/libs/auth';
import { isCloudMode } from '@/libs/auth/cloud-staff';
import { assertRight } from '@/libs/auth/member-level';
import { ownsWorkspace } from '@/libs/auth/workspace-owner';

import { isSelfHosted } from './self-hosted';

/**
 * For the routes of the set-up that work on one computer only (the Zernio key that signs the owner in, the ad platform login that
 * returns to a loopback address, the model sign-ins, the earlier data): a signed-in person, on a self-hosted install. Neither the
 * cloud nor the hosted Madison has them. The routes of the steps themselves use `requireOnboardingApi`.
 */
export async function requireSetupApi(): Promise<void> {
  await requireStaffApi();
  if (!isSelfHosted())
    throw new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'This Madison has no set-up steps' });
}

/** The same for a change. It must come from a page of this app, which is also where Zernio sends the person back: its origin. */
export async function requireSetupChange(request: Request): Promise<string> {
  await requireSetupApi();
  return sameOrigin(request);
}

function sameOrigin(request: Request): string {
  const origin = ownPageOrigin(request.headers);
  if (!origin) throw notOwnPage();
  return origin;
}

/**
 * For the company settings that the set-up, Ad accounts and Settings pages read and change (the ad accounts, the company's name): the
 * owner of a self-hosted Madison, as for the set-up; in a hosted Madison with many workspaces, a signed-in member reads
 * them and only the owner changes them (`requireSettingsChange`), and the settings are the ones of that person's workspace
 * (workspace-settings-write.ts). What a member does next to that: libs/auth/member-level.ts. No other install has them.
 */
export async function requireSettingsApi(): Promise<void> {
  if (!isCloudMode()) return requireSetupApi();
  await requireStaffApi();
}

/** The same for a change: also from a page of this app, and in the cloud by an owner of the workspace. */
export async function requireSettingsChange(request: Request): Promise<string> {
  if (!isCloudMode()) return requireSetupChange(request);
  return (await requireOwnerChange(request)).origin;
}

/**
 * A change by an owner of a hosted workspace, from a page of this app. A route that opens the workspace itself works in this
 * `workspaceId`: a second read of the session could be of another one.
 */
export async function requireOwnerChange(request: Request): Promise<{ origin: string; workspaceId: string; userId: string }> {
  const { workspaceId, userId } = await requireStaffApi();
  const origin = sameOrigin(request);
  if ((await withWorkspace(workspaceId, (db) => roleOf(db as unknown as MembersDb, workspaceId, userId))) !== 'owner')
    throw new ApiError({
      code: ErrorCodes.INSUFFICIENT_PERMISSIONS,
      status: 403,
      message: 'Only the owner of the workspace can change this',
    });
  return { origin, workspaceId, userId };
}

/**
 * For the routes of the set-up steps that work per workspace (`/api/setup`, its story, its end, the rules and the brain step): the
 * owner of a self-hosted Madison, as for the set-up; in a hosted Madison with many workspaces, a signed-in member reads them, and
 * the workspace is the one of that person's session. The single hosted Madison has no set-up.
 */
export async function requireOnboardingApi(): Promise<void> {
  if (!isCloudMode()) return requireSetupApi();
  await requireStaffApi();
}

/** The same for a press of a step: in the cloud only an owner of the workspace sets it up (`requireSettingsChange`). */
export async function requireOnboardingChange(request: Request): Promise<string> {
  if (!isCloudMode()) return requireSetupChange(request);
  return requireSettingsChange(request);
}

/**
 * For the Export and the Import of the brain: the owner of a self-hosted Madison, as for the set-up. In the cloud, a signed-in
 * member; the brain store of the request (store/index.ts) is the one of that person's workspace, from the session.
 */
export async function requireBrainTransfer(): Promise<void> {
  if (!hasCloudBrainStore()) return requireSetupApi();
  await requireStaffApi();
}

/** The same for an import or its undo: also from a page of this app, and with the right to chat. Gives who it is in the cloud, for the brain's history. */
export async function requireBrainTransferChange(request: Request): Promise<string | null> {
  if (!hasCloudBrainStore()) {
    await requireSetupChange(request);
    return null;
  }
  const caller = await requireStaffApi();
  sameOrigin(request);
  await assertRight(caller, 'chat');
  return caller.email ?? null;
}

/**
 * Whether this person may import with Replace, which removes the files that the zip does not have: the owner of a self-hosted Madison,
 * and in the cloud an owner of the workspace, as for a delete of brain files.
 */
export async function mayReplaceBrain(): Promise<boolean> {
  const staff = await requireStaffApi();
  return !hasCloudBrainStore() || ownsWorkspace(staff);
}

/**
 * For a delete of brain files, or its undo: an owner of a workspace in the cloud, from a page of this app. Gives who it is, for
 * the brain's history. A self-hosted Madison has no such delete: its person has the folder.
 */
export async function requireBrainDelete(request: Request): Promise<string> {
  const caller = await requireStaffApi();
  if (!hasCloudBrainStore())
    throw new ApiError({
      code: ErrorCodes.RESOURCE_NOT_FOUND,
      status: 404,
      message: 'The brain of this Madison is a folder: delete files there',
    });
  sameOrigin(request);
  if (!(await ownsWorkspace(caller)))
    throw new ApiError({
      code: ErrorCodes.INSUFFICIENT_PERMISSIONS,
      status: 403,
      message: 'Only the owner of the workspace can delete brain files',
    });
  return caller.email ?? 'owner';
}

/**
 * For a decision on the brain files a chat staged: a person who may chat. In the cloud, where it publishes to the workspace's brain
 * store, also from a page of this app, as an import of the brain.
 */
export async function requireStagedBrainDecision(request: Request): Promise<Awaited<ReturnType<typeof requireStaffApi>>> {
  const staff = await requireStaffApi();
  if (isCloudMode()) sameOrigin(request);
  await assertRight(staff, 'chat');
  return staff;
}

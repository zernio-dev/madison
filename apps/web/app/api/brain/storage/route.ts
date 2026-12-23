import { NextResponse } from 'next/server';
import { z } from 'zod';

import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { brainStore } from '@madison/core/madison/brain/store';

import { BODY_LIMITS } from '@/libs/api/body';
import { NO_STORE, readJsonBody, withApiErrors, zodToApiError } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';
import { ownsWorkspace } from '@/libs/auth/workspace-owner';
import { requireBrainDelete } from '@/libs/setup/require-setup-api';

const changeSchema = z.union([
  /** `version`: the one of the list that the person saw. A file that changed since is not deleted, and then none is. */
  z.strictObject({
    files: z
      .array(z.strictObject({ path: z.string().max(1024), version: z.string().max(200) }))
      .min(1)
      .max(1000),
  }),
  /** The delete to take back, while it is the last change of the brain. */
  z.strictObject({ undo: z.string().regex(/^[0-9a-f]{40}$/) }),
]);

const notHere = () =>
  new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'The brain of this Madison has no storage limit' });

/**
 * What the brain takes of its limits and its largest files, for the Storage view of the Brain page. Any member of the workspace;
 * `owner`: this person may delete. Only in the cloud: a self-hosted brain is a folder with no limit (404).
 */
export const GET = withApiErrors('brain/storage', async () => {
  const staff = await requireStaffApi();
  const store = await brainStore();
  if (!store.storage) throw notHere();
  const [storage, owner] = await Promise.all([store.storage(), ownsWorkspace(staff)]);
  return NextResponse.json({ ...storage, owner }, { headers: NO_STORE });
});

/** Deletes files of the brain, or takes the last delete back: an owner of the workspace, from a page of this app. */
export const POST = withApiErrors('brain/storage', async (request: Request) => {
  const author = await requireBrainDelete(request);
  const store = await brainStore();
  if (!store.deleteFiles || !store.undoDelete) throw notHere();
  const input = await readJsonBody(request, BODY_LIMITS.BRAIN_CHANGE);
  const parsed = changeSchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  const change = parsed.data;
  const result = 'undo' in change ? await store.undoDelete(change.undo, author) : await store.deleteFiles({ files: change.files, author });
  return NextResponse.json({ result }, { headers: NO_STORE });
});

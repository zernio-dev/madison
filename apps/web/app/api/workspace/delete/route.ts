import { z } from 'zod';

import type { MadisonDb } from '@madison/core/madison/types';
import { deleteWorkspace } from '@madison/core/madison/workspace-exit/delete';
import { readLoginToEnd } from '@madison/core/madison/zernio-login/hosted-login';

import { evenWhenLeft } from '@/libs/api/after-answer';
import { NO_STORE, readJsonBody, withoutWorkspace } from '@/libs/api/route';
import { deleteCaller, newWorkspaceAfter } from '@/libs/workspace-exit';

const Body = z.object({ confirm: z.string() });

/**
 * Deletes the caller's hosted workspace for good, with all its data: rows, files, chat state (workspace-exit/delete.ts).
 * Only in a hosted Madison, only for the workspace's owner, and only with `{ "confirm": "<workspace id>" }`: the id typed again.
 * It leaves one audit row, `workspace.deleted`. A delete that failed halfway is finished by the same call again, so `deleteCaller`
 * also lets in the owner of a workspace that is being deleted. `newWorkspace`: when a sign-in may make a new one.
 * `loginEnded`: false when Zernio did not confirm that Madison's access there ended.
 */
export const POST = withoutWorkspace('workspace/delete', async (request: Request) => {
  const caller = await deleteCaller(request);
  const parsed = Body.safeParse(await readJsonBody(request));
  // Once the rows are gone, nobody can run it again to end the Zernio login.
  const { removed, loginEnded } = await evenWhenLeft(
    deleteWorkspace({
      ...caller,
      confirm: parsed.success ? parsed.data.confirm : undefined,
      takeLogin: (db) => readLoginToEnd(db as unknown as MadisonDb, caller.workspaceId, process.env),
    }),
  );
  const newWorkspace = await newWorkspaceAfter(caller);
  return Response.json({ deleted: caller.workspaceId, removed, loginEnded, newWorkspace }, { headers: NO_STORE });
});

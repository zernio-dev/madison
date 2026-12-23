import { eq } from 'drizzle-orm';

import { errorForLog } from '@madison/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { withWorkspace } from '@madison/core/db/client';
import { madisonSignups } from '@madison/core/db/schema/madison-signups';
import { madisonWorkspaces } from '@madison/core/db/schema/madison-tenancy';
import { exportBrain } from '@madison/core/madison/brain/brain-transfer';
import { isSuspendedByStaff, type NewWorkspace, whenNewWorkspace } from '@madison/core/madison/cloud/new-workspace';
import { cloudMode } from '@madison/core/madison/install-mode';
import { shownCompanyName } from '@madison/core/madison/setup/company-name';
import type { MadisonDb } from '@madison/core/madison/types';
import { isAdopted } from '@madison/core/madison/workspace-exit/delete';
import type { StoredChatEvent } from '@madison/core/madison/workspace-chat-rpc';
import type { InWorkspace, OwnerCheck } from '@madison/core/madison/workspace-exit/export';
import { type WorkspaceBrain, workspaceStores, type WorkspaceStores } from '@madison/core/madison/workspace-exit/stores';

import { notOwnPage, ownPageOrigin } from '@/libs/api/own-page';
import { requireDeleteCaller, requireStaffApi, type StaffSession, staffWorkspaceId } from '@/libs/auth';
import { readAuthConfig } from '@/libs/auth/config';
import { ownsWorkspace } from '@/libs/auth/workspace-owner';
import { plainName } from '@/libs/plain-name';
import { isSelfHosted } from '@/libs/setup/self-hosted';

/** Each read and write of a workspace's rows: in a hosted Madison one transaction, held to that workspace (db/client.ts). */
const inWorkspace: InWorkspace = (workspaceId, run) => withWorkspace(workspaceId, (db) => run(db as unknown as MadisonDb));

/** The same for the delete, which works on a workspace that is being deleted: nothing else may open one. */
const inDeletingWorkspace: InWorkspace = (workspaceId, run) =>
  withWorkspace(workspaceId, (db) => run(db as unknown as MadisonDb), undefined, { deleting: true });

const notHere = () => new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'Not found' });
const storesMissing = () =>
  new ApiError({
    code: ErrorCodes.FEATURE_NOT_AVAILABLE,
    status: 503,
    message: 'The files of this workspace cannot be reached now. Try again later',
  });

/** The brain's zip as the agent service of a self-hosted install streams it; null when it sends none. */
async function selfHostedBrain(): Promise<WorkspaceBrain | null> {
  const { body } = await exportBrain();
  return body ? { zip: new Uint8Array(await new Response(body).arrayBuffer()) } : null;
}

export type ExportCaller = {
  workspaceId: string;
  owner: OwnerCheck;
  inWorkspace: InWorkspace;
  brain: () => Promise<WorkspaceBrain | null>;
  chatEvents?: (chatId: string, after: number) => Promise<StoredChatEvent[]>;
};

/**
 * Who asks for an export, and where its parts come from. A hosted Madison (MADISON_MODE=cloud): a member of the caller's
 * workspace, checked to be its owner by the export, with the brain from its R2 store and the chats from its Durable Object. A self-hosted install: its one signed-in
 * owner, with the brain from the agent service. The single hosted Madison of a company with Log in with Zernio has no export.
 */
export async function exportCaller(): Promise<ExportCaller> {
  const caller = await requireStaffApi();
  if (cloudMode()) {
    const stores = workspaceStores();
    if (!stores) throw storesMissing();
    return {
      workspaceId: caller.workspaceId,
      owner: { kind: 'member-row', userId: caller.userId },
      inWorkspace,
      brain: () => stores.brain.exportFiles(caller.workspaceId),
      chatEvents: (chatId, after) => stores.state.chatEvents(caller.workspaceId, chatId, after),
    };
  }
  if (!isSelfHosted()) throw notHere();
  return {
    workspaceId: caller.workspaceId,
    owner: { kind: 'install-owner', userId: caller.userId },
    inWorkspace,
    brain: selfHostedBrain,
  };
}

/**
 * Who asks for a delete: only in a hosted Madison, a member of the caller's workspace (the delete checks that they are its
 * owner) or the owner of a workspace whose delete stopped halfway, from a page of this app (its `Origin`). Both stores must be
 * there: a delete that cannot reach the files must not start.
 */
export async function deleteCaller(
  request: Request,
): Promise<{ workspaceId: string; owner: { kind: 'member-row'; userId: string }; inWorkspace: InWorkspace; stores: WorkspaceStores }> {
  if (!cloudMode()) throw notHere();
  const caller = await requireDeleteCaller();
  if (!ownPageOrigin(request.headers)) throw notOwnPage('Delete the workspace from its Settings page');
  const stores = workspaceStores();
  if (!stores) throw storesMissing();
  return {
    workspaceId: caller.workspaceId,
    owner: { kind: 'member-row', userId: caller.userId },
    inWorkspace: inDeletingWorkspace,
    stores,
  };
}

/**
 * When the person who deleted their workspace may have a new one, for the page after it: the rule of the sign-in. The workspace is
 * gone by now, so a read that fails is no failed delete: it answers `now`, and the sign-in says it when that is wrong.
 */
export async function newWorkspaceAfter({ workspaceId, owner }: { workspaceId: string; owner: { userId: string } }): Promise<NewWorkspace> {
  const config = readAuthConfig();
  if (config.mode !== 'cloud') return 'now';
  const { infraUsdPerMonth } = config.caps;
  return withWorkspace(
    workspaceId,
    async (db) => {
      const s = madisonSignups;
      const [last] = await db.select().from(s).where(eq(s.userId, owner.userId)).limit(1);
      return (await whenNewWorkspace(db, last, { infraUsdPerMonth })).when;
    },
    undefined,
    { deleting: true },
  ).catch((error: unknown) => {
    console.error('[workspace/delete] when a new workspace may come was not read:', errorForLog(error));
    return 'now' as const;
  });
}

/** What Settings shows an owner about the export and the delete of their hosted workspace. */
export type WorkspaceExit = {
  /** What the delete's route gets as `confirm`. */
  workspaceId: string;
  /** What the person types to confirm. */
  name: string;
  /** False for a workspace that came from an older install (cloud/adopt.ts): the server refuses its delete. */
  canDelete: boolean;
  /** Staff suspended the workspace: its owner gets no new free one after a delete. */
  suspended: boolean;
};

/** For the Settings page of a hosted workspace, in the workspace of its signed-in person: null for a member who is not an owner. */
export async function readWorkspaceExit(staff: StaffSession): Promise<WorkspaceExit | null> {
  if (!(await ownsWorkspace(staff))) return null;
  const workspaceId = staffWorkspaceId(staff);
  return inWorkspace(workspaceId, async (db) => {
    const [row] = await db
      .select({ name: madisonWorkspaces.name })
      .from(madisonWorkspaces)
      .where(eq(madisonWorkspaces.id, workspaceId))
      .limit(1);
    return {
      workspaceId,
      // The name that the app shows; before a person gave the company one, the name that the sign-up gave the workspace.
      name: plainName(shownCompanyName() ?? row?.name ?? '') || workspaceId,
      canDelete: !(await isAdopted(db, workspaceId)),
      suspended: await isSuspendedByStaff(db, workspaceId),
    };
  });
}

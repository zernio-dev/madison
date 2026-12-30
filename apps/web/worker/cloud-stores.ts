import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { currentWorkspaceId } from '@madison/core/db/client';
import { setCloudBrainStore } from '@madison/core/madison/brain/store';
import { setCloudChatObjects, type WorkspaceChatObject } from '@madison/core/madison/chat/agent-backend';
import { pageStaff } from '@madison/core/limits/page-staff';
import { loadWorkspaceLimits } from '@madison/core/limits/pg';
import { readCaps } from '@madison/core/limits/policy';
import { R2BrainStore, type R2BucketLike, workspaceBrainStoreOn } from '@madison/core/madison/brain/store/r2';
import type { StorageCaps } from '@madison/core/madison/brain/store/types';
import { setCloudSweepQueue, type SweepOrder } from '@madison/core/madison/services/sweep-queue';
import { type RulesOrder, setCloudRulesQueue } from '@madison/core/madison/setup/rules-queue';
import { registerWorkspaceStores } from '@madison/core/madison/workspace-exit/stores';

/** The bindings the cloud stores read (wrangler.jsonc). */
export interface StoreBindings {
  /** The brain bucket: `ws/<workspace id>/brain/`. */
  BRAIN?: R2BucketLike;
  /**
   * The Workspace Durable Object (infra/worker), one per workspace by its id. The deploy leaves it out while the workspace
   * Worker is not deployed: chat then answers 503.
   */
  WORKSPACE?: { getByName(name: string): WorkspaceChatObject };
  /** The queue of the checks and of the alerts to make, which the scheduler Worker reads. Without it no check starts by hand. */
  SWEEPS?: { sendBatch(messages: { body: SweepOrder | RulesOrder; contentType: 'json' }[]): Promise<unknown> };
}

/**
 * The workspace of this request, as the shared route wrapper opened it (`withApiErrors` › `withMadisonRequest`, from the
 * signed-in member's session). Never a value of the request itself. Outside such a request nothing is served.
 */
function requestWorkspaceId(): string {
  const workspaceId = currentWorkspaceId();
  if (!workspaceId)
    throw new ApiError({ code: ErrorCodes.INSUFFICIENT_PERMISSIONS, status: 403, message: 'This request has no workspace' });
  return workspaceId;
}

const MB = 1024 * 1024;
const SUSPENDED = 'This workspace is suspended, so nothing was changed. You can still read everything. Write to zernio.com/support.';

/**
 * The workspace's storage caps: the install's (MADISON_CAP_STORAGE_MB, MADISON_CAP_FILE_MB) with the workspace's
 * own overrides, read in the request's workspace when the store needs them. A setting that is not valid, or a workspace
 * with no row, fails the write closed. A suspended workspace takes no new file: every write asks how big one file may be, and the page of the
 * storage, which only reads, does not.
 */
export const workspaceStorageCaps: StorageCaps = {
  maxBytes: async (workspaceId) => (await limitsOf(workspaceId)).caps.storageMb * MB,
  maxFileBytes: async (workspaceId) => {
    const { status, caps } = await limitsOf(workspaceId);
    if (status === 'suspended') throw new ApiError({ code: ErrorCodes.INSUFFICIENT_PERMISSIONS, status: 403, message: SUSPENDED });
    return caps.fileMb * MB;
  },
  deleted: async (workspaceId) => (await loadWorkspaceLimits(undefined, workspaceId, readCaps(process.env)))?.status === 'deleting',
  // People see no meter: staff hear of a brain that gets full (limits/staff-alert.ts), once a month for each cap. A change that found no room
  // counts for its day: the brain itself can be almost empty, and staff must still hear when it is full.
  seen: async (workspaceId, { used, max, refused }) => {
    const window = refused ? 'day' : 'month';
    await pageStaff(workspaceId, { cap: 'storageMb', used: used.bytes / MB, max: max.bytes / MB, refused }, window);
    await pageStaff(workspaceId, { cap: 'brainFiles', used: used.files, max: max.files, refused }, window);
  },
};

async function limitsOf(workspaceId: string) {
  const row = await loadWorkspaceLimits(undefined, workspaceId, readCaps(process.env));
  if (!row) throw new ApiError({ code: ErrorCodes.INSUFFICIENT_PERMISSIONS, status: 403, message: 'This workspace has no limits row' });
  return row;
}

/**
 * Registers the cloud's stores with the app (once per request; the same bindings each time): the brain, the R2 store of
 * the request's workspace (packages/core/madison/brain/store) with its storage caps; the chats, the Workspace Durable
 * Object of the request's workspace (packages/core/madison/chat/agent-backend.ts); and both again for the export and the
 * delete of a whole workspace (packages/core/madison/workspace-exit), which name the workspace themselves. A binding that is missing registers
 * nothing, and its routes answer 503.
 */
export function registerCloudStores(bindings: StoreBindings): void {
  const bucket = bindings.BRAIN;
  if (bucket) {
    setCloudBrainStore(async () => new R2BrainStore({ bucket, workspaceId: requestWorkspaceId(), caps: workspaceStorageCaps }));
    // By workspace id, not of the request's: the join of an invite asks whether the person's own workspace has files (libs/join.ts).
    registerWorkspaceStores({ brain: workspaceBrainStoreOn(bucket) });
  }
  const objects = bindings.WORKSPACE;
  // The object of a workspace is named by its id; the chat backend asks for the request's workspace only.
  if (objects) {
    setCloudChatObjects((workspaceId) => objects.getByName(workspaceId));
    registerWorkspaceStores({
      state: {
        chatEvents: (workspaceId, chatId, after) => objects.getByName(workspaceId).chatEvents(workspaceId, chatId, after),
        destroy: (workspaceId) => objects.getByName(workspaceId).destroyWorkspace(workspaceId),
      },
    });
  }
  const checks = bindings.SWEEPS;
  if (checks) {
    setCloudSweepQueue(async (orders) => {
      await checks.sendBatch(orders.map((body) => ({ body, contentType: 'json' })));
    });
    setCloudRulesQueue(async (body) => {
      await checks.sendBatch([{ body, contentType: 'json' }]);
    });
  }
}

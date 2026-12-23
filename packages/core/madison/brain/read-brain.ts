import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { logger } from '@madison/core/logger';
import { isAgentUnavailable, readAgentBrain } from '../services/agent-client';
import type { Brain } from './contract';
import { cloudMode } from '../install-mode';
import { ownFiles } from './own-files';
import { brainStore, hasCloudBrainStore } from './store';
import { brainMapOf } from './store/map';
import type { R2BrainStore } from './store/r2';

/** A madison-agentd that is off or does not answer is one 503, which the Brain view words for staff. */
export async function unreachableAs503<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (!isAgentUnavailable(error)) throw error;
    logger.warn('[madison/brain] madison-agentd not reached', { error: error instanceof Error ? error.message : String(error) });
    throw new ApiError({ code: ErrorCodes.TEMPORARILY_UNAVAILABLE, status: 503, message: 'madison-agentd cannot be reached' });
  }
}

/**
 * The R2 store of this request's workspace, in the cloud; null on a self-hosted Madison, whose brain madison-agentd reads.
 * A cloud install with no R2 store registered is a 503 (brainStore), never a read of madison-agentd.
 */
export async function cloudBrainStore(): Promise<R2BrainStore | null> {
  if (!hasCloudBrainStore() && !cloudMode()) return null;
  const store = await brainStore();
  // By its kind, not instanceof: a bundle may hold two copies of the class.
  if (store.kind === 'r2') return store as R2BrainStore;
  throw new ApiError({ code: ErrorCodes.TEMPORARILY_UNAVAILABLE, status: 503, message: 'The brain store of this Madison is not ready' });
}

/**
 * The map of Madison's knowledge base: madison-agentd's, or in the cloud the workspace's R2 brain (store/map.ts). `own`: with Madison's
 * own files under the workspace's, which madison-agentd's map always has.
 */
export async function readBrain({ own = false }: { own?: boolean } = {}): Promise<Brain> {
  const store = await cloudBrainStore();
  if (!store) return unreachableAs503(readAgentBrain);
  return brainMapOf(store, own ? { own: await ownFiles() } : {});
}

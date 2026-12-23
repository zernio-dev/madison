import type { ZipInput } from '../brain/store/zip';
import type { StoredChatEvent } from '../workspace-chat-rpc';

/**
 * The parts of a hosted workspace that are not in Postgres, as the export and the delete of a workspace see them. The cloud
 * code that owns each store registers it when its Worker starts; this folder never reaches R2 or a Durable Object itself.
 *
 * - brain: the files under the workspace's R2 prefix `ws/<id>/` (the brain, its images, the agent's saved sessions).
 * - state: the workspace's Durable Object (chat state, cards, alarms) and the sandbox it owns.
 *
 * Both deletes must be safe to call again: a delete that failed halfway is run again from the start.
 */
export interface WorkspaceBrainStore {
  /** The brain's files, each read when its turn comes; null when the workspace has no brain yet. */
  exportFiles(workspaceId: string): Promise<{ files: AsyncIterable<ZipInput> } | null>;
  /** Whether any object is under the workspace's prefix: false proves that it never had a brain or a saved session. */
  hasFiles(workspaceId: string): Promise<boolean>;
  /** Removes every object under the workspace's prefix. */
  deleteAll(workspaceId: string): Promise<void>;
}

/** The brain of an export: its files (hosted), or the one zip that madison-agentd gives (self-hosted). */
export type WorkspaceBrain = { files: AsyncIterable<ZipInput> } | { zip: Uint8Array };

export interface WorkspaceStateStore {
  /** The next part of a chat's events after `after`, oldest first; empty at the end. Postgres has no messages of a cloud chat. */
  chatEvents(workspaceId: string, chatId: string, after: number): Promise<StoredChatEvent[]>;
  /** Stops the workspace's run and its sandbox, and removes all the storage of its Durable Object. */
  destroy(workspaceId: string): Promise<void>;
}

export type WorkspaceStores = { brain: WorkspaceBrainStore; state: WorkspaceStateStore };

let registered: Partial<WorkspaceStores> = {};

/** Called once by the cloud Worker that has the bindings. A later call replaces what it names. */
export function registerWorkspaceStores(stores: Partial<WorkspaceStores>): void {
  registered = { ...registered, ...stores };
}

/** Both stores, or null while one is missing: an export and a delete must then not start. */
export function workspaceStores(): WorkspaceStores | null {
  const { brain, state } = registered;
  return brain && state ? { brain, state } : null;
}

/** The brain store alone, for the join of an invite, which asks whether a workspace has files; null when none is registered. */
export const workspaceBrainStore = (): WorkspaceBrainStore | null => registered.brain ?? null;

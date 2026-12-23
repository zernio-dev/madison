import type { CompanyConfig } from './company-schema.ts';
import type { ZernioSource } from './workspace-chat-rpc.ts';

/**
 * The workspace that the code runs for in a hosted Madison with many workspaces (MADISON_MODE=cloud): its id, its company
 * settings (madison_workspace_settings) and what it calls Zernio with, opened. Only `withMadisonWorkspace` (workspaces.ts) sets
 * it, for the code under it. A self-hosted install has none: it has one workspace, its madison.yaml and its own key.
 *
 * This file imports no runtime code, and nothing of Node: config.ts reaches it, and the browser loads config.ts. The
 * store itself (an AsyncLocalStorage) is made by workspace-context-store.ts, which only server code imports. It lives on
 * the process, so the two copies of a module that Next can load (pages and routes) read the same one. Where the store
 * was never made (the browser, or a process that opens no workspace), there is no workspace context.
 */
export interface WorkspaceContext {
  readonly workspaceId: string;
  /** `changeWorkspaceSettings` sets it after a write, so the rest of the request reads the new settings. */
  company: CompanyConfig;
  /**
   * What the workspace calls Zernio with: the token of its Zernio login, else its stored API key (zernio-login/workspace-credential.ts).
   * Null until a person connects Zernio; `storeZernioKey` sets it for the rest of the scope.
   */
  zernioKey: string | null;
  /** The state of the workspace's Zernio login; null or missing without one. */
  zernioLogin?: 'connected' | 'reconnect' | 'unavailable' | null;
  /** What `zernioKey` came from: an ad account that is chosen with it is only saved while that is still so (zernio-login/keep-workspace.ts). */
  zernioSource?: ZernioSource | null;
  /** The signed-in person of a request (`withMadisonRequest`), for the audit of what they change; none for a job. */
  readonly userId?: string;
}

/** The store's name on the process (workspace-context-store.ts makes it). */
export const WORKSPACE_STORE = '__madisonWorkspaceContext';

type Store = { getStore(): WorkspaceContext | undefined };

/** The workspace of the code that runs now, or undefined outside `withMadisonWorkspace`. */
export const workspaceContext = (): WorkspaceContext | undefined =>
  (globalThis as { [WORKSPACE_STORE]?: Store })[WORKSPACE_STORE]?.getStore();

/** What a read of a workspace's settings says in cloud mode outside `withMadisonWorkspace`: there is no install-wide one. */
export const NO_WORKSPACE = 'MADISON_MODE=cloud: this runs for no workspace (call it inside withMadisonWorkspace)';

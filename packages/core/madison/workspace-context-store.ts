import { AsyncLocalStorage } from 'node:async_hooks';
import { WORKSPACE_STORE, type WorkspaceContext } from './workspace-context.ts';

// The store of workspace-context.ts, for server code only: workspaces.ts imports it, the browser never does.
const held = globalThis as { [WORKSPACE_STORE]?: AsyncLocalStorage<WorkspaceContext> };
const store = (held[WORKSPACE_STORE] ??= new AsyncLocalStorage<WorkspaceContext>());

/** Runs `run` for the workspace of `context`. */
export const runInWorkspaceContext = <T>(context: WorkspaceContext, run: () => T): T => store.run(context, run);

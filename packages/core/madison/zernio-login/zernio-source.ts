import type { ZernioSource } from '../workspace-chat-rpc';

/** Whether both are of one Zernio workspace. Without both ids only the same login or key counts. */
export const sameSource = (a: ZernioSource | null | undefined, b: ZernioSource | null | undefined): boolean => {
  if (!a || !b) return false;
  return a.zernioWorkspaceId && b.zernioWorkspaceId ? a.zernioWorkspaceId === b.zernioWorkspaceId : a.since === b.since;
};

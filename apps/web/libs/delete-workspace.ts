import type { NewWorkspace } from '@madison/core/madison/cloud/new-workspace';

import { leaveDeletedWorkspace } from '@/libs/auth/leave';
import { leaveWhenSignedOut, markEnding } from '@/libs/auth/signed-out';

import { failureOf } from './download';
import { LONG_LIMIT_MS, timedFetch } from './timed-fetch';

/** The page of a delete that did not end (app/delete-workspace). It reads on the server how far the delete came. */
const HALFWAY_PAGE = '/delete-workspace';

/**
 * Deletes the workspace of the signed-in owner, and then leaves the app for the page that says so. An answer that says in
 * words why the delete did not start, or cannot end yet, throws them. Any other failure can leave the delete halfway: the browser then opens
 * the page that knows how far it came. `onHalfway`: what that page itself does in its place.
 */
export async function deleteWorkspaceHere(
  workspaceId: string,
  onHalfway: () => void = () => window.location.assign(HALFWAY_PAGE),
): Promise<void> {
  markEnding(true);
  const response = await timedFetch('/api/workspace/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirm: workspaceId }),
    cache: 'no-store',
    limitMs: LONG_LIMIT_MS,
  }).catch(() => null);
  // It stays marked only when the workspace is gone: the browser then leaves for the page that says so.
  if (!response?.ok) markEnding(false);
  if (response) leaveWhenSignedOut(response);
  // 503 with words of Madison's: a store of the workspace is not there, or its work has not ended yet. The same button tries again.
  // The page of a proxy says nothing about the delete.
  const said = response?.status === 503 && (response.headers.get('content-type') ?? '').includes('application/json');
  if (response && !response.ok && (response.status < 500 || said)) throw await failureOf(response, true);
  if (!response?.ok) return onHalfway();
  const { newWorkspace = 'now', loginEnded = true } = (await response.json().catch(() => ({}))) as {
    newWorkspace?: NewWorkspace;
    loginEnded?: boolean;
  };
  const say = new URLSearchParams({ ...(newWorkspace === 'now' ? {} : { new: newWorkspace }), ...(loginEnded ? {} : { zernio: 'check' }) });
  await leaveDeletedWorkspace();
  window.location.assign(say.size === 0 ? '/workspace-deleted' : `/workspace-deleted?${say}`);
}

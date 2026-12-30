import { ApiError } from '../../api/errors';
import { hasRight } from '../members/levels';
import { type MembersDb, roleOfEmail } from '../members/members';
import { findChatSession } from '../repositories/chat.repository';
import type { MadisonDb } from '../types';
import { AGENT_ACTION_WRITES, type AgentActionCaller, type AgentActionTool } from './contract';
import { runAgentAction } from './run-agent-action';

/** One call of a cloud chat, with who it is for: the person whose words the turn follows, and for a write who allowed it. */
export interface CloudAction {
  chatId: string;
  staffEmail: string;
  approvedBy: string | null;
  tool: AgentActionTool;
  input: Record<string, unknown>;
}
/** What the tool answers, or why the app refused the call: nothing was changed then. Anything else throws. */
export type CloudActionResult = { ok: true; result: unknown } | { ok: false; message: string };

/**
 * A routine, alert or chat tool of a cloud chat (infra/worker), as the internal route `agent-actions` runs it for a
 * self-hosted one. The caller opened the workspace (row-level security): in one transaction (`withMadisonWorkspace`), but for
 * launch_chat as a request of the app (`withMadisonRequest`): the new chat's row must be there for others before its first message
 * starts a run. The workspace, the chat, the person and the Allow come from the run that the workspace's object knows, never from the call.
 */
export async function runCloudAction(
  db: MembersDb & MadisonDb,
  workspaceId: string,
  action: CloudAction,
  launch: Pick<AgentActionCaller, 'later' | 'launchMs'> = {},
): Promise<CloudActionResult> {
  const { chatId, staffEmail, approvedBy, tool, input } = action;
  // The workspace's object asks for the Allow. Checked here too, so that no other caller can leave it out.
  if (!approvedBy && AGENT_ACTION_WRITES.includes(tool))
    return { ok: false, message: 'A person must allow this change on its card first.' };
  const chat = await findChatSession(db, { workspaceId, sessionId: chatId });
  if (!chat) return { ok: false, message: 'This chat was deleted.' };
  const role = await roleOfEmail(db, workspaceId, staffEmail);
  if (!role) return { ok: false, message: 'The person who asked is no longer in this workspace. Someone who is can ask again.' };
  // Also for a read: the turn acts for this person, and they may ask Madison nothing now.
  if (!hasRight(role, 'chat'))
    return { ok: false, message: 'The person who asked can only view this workspace now. Someone who may chat can ask again.' };
  try {
    const result = await runAgentAction({
      caller: { workspaceId, sessionId: chatId, staffEmail, ownerEmail: chat.userEmail, ...(approvedBy ? { approvedBy } : {}), ...launch },
      request: { tool, input },
      hideValues: true,
    });
    return { ok: true, result };
  } catch (error) {
    // A refusal of the app's own checks, in its words. A failure (5xx) does not say whether the change was made. A 503 of launch_chat does:
    // the workspace's object refused the first message (it restarts), and Madison says what became of the new chat.
    if (error instanceof ApiError && (error.status < 500 || (tool === 'launch_chat' && error.status === 503)))
      return { ok: false, message: error.message };
    throw error;
  }
}
